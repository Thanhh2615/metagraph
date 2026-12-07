import { isRecord, readString } from '../../core/utils/guard.js';
import { type DomainCallOptions, type DomainContext, readPath, requireNonEmpty, toExecuteOptions } from '../_shared/context.js';
import { createClientMutationId } from '../_shared/text.js';
import { resolveActorId } from './profile.js';
import { reauthenticatePassword } from './security.js';
import type { ContactPoint, MutationOutcome, RemoveContactsSummary, RemoveUnusedContactsOptions } from './types.js';

/** Lists email and phone contact points registered on the active account. */
export async function listContactPoints(ctx: DomainContext, options?: DomainCallOptions): Promise<ContactPoint[]> {
  const res = await ctx.executor.execute<unknown>(
    'account.listContactPoints',
    { interface: 'WEB' },
    toExecuteOptions(options),
  );
  const rawList = Array.isArray(res.data) ? res.data : readPath(res.raw.mergedData, ['fxcal_settings.node.all_contact_points']);
  if (!Array.isArray(rawList)) return [];
  const points: ContactPoint[] = [];
  for (const item of rawList) {
    if (!isRecord(item)) continue;
    const contactPointType = readString(item, 'contact_point_type');
    const normalizedContactPoint = readString(item, 'normalized_contact_point');
    if (contactPointType === undefined || normalizedContactPoint === undefined) continue;
    points.push({
      contactPointType,
      normalizedContactPoint,
      ...(typeof item['is_verified'] === 'boolean' ? { verified: item['is_verified'] } : {}),
      raw: item,
    });
  }
  return points;
}

/** Deletes a contact point, optionally performing password re-authentication and retrying once on failure. */
export async function deleteContactPoint(
  ctx: DomainContext,
  contactPoint: string,
  options?: DomainCallOptions & { readonly contactPointType?: 'EMAIL' | 'PHONE_NUMBER'; readonly password?: string },
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const cleanContact = requireNonEmpty(contactPoint, 'contactPoint');
  const contactType = options?.contactPointType ?? 'EMAIL';
  const dispatchDelete = () => ctx.executor.execute<unknown>(
    'account.deleteContactPoint',
    {
      normalized_contact_point: cleanContact,
      contact_point_type: contactType,
      selected_accounts: [actorId],
      client_mutation_id: createClientMutationId(),
      family_device_id: 'device_id_token',
    },
    toExecuteOptions(options, { allowErrorFrames: true }),
  );

  let res = await dispatchDelete();
  if (res.raw.errors.length > 0 && options?.password) {
    const reauth = await reauthenticatePassword(ctx, options.password, options);
    if (reauth.success) res = await dispatchDelete();
  }
  const deleted = res.raw.errors.length === 0 && res.data !== undefined;
  return { success: deleted, data: res.data, raw: res.raw };
}

function isAllowedEmailDomain(email: string, allowedDomains?: readonly string[]): boolean {
  if (allowedDomains === undefined || allowedDomains.length === 0) return true;
  const lower = email.toLowerCase();
  return allowedDomains.some((domain) => lower.endsWith(`@${domain.toLowerCase().replace(/^@/, '')}`));
}

/** Removes unused email contact points other than `keepEmail`, reporting skipped and failed items. */
export async function removeUnusedEmails(
  ctx: DomainContext,
  options: RemoveUnusedContactsOptions,
): Promise<RemoveContactsSummary> {
  const keepEmail = requireNonEmpty(options.keepEmail, 'keepEmail').toLowerCase();
  const points = await listContactPoints(ctx, options);
  const deleted: string[] = [];
  const skippedUnsupported: string[] = [];
  const failed: string[] = [];

  for (const point of points) {
    if (point.contactPointType !== 'EMAIL') {
      skippedUnsupported.push(point.normalizedContactPoint);
      continue;
    }
    if (point.normalizedContactPoint.toLowerCase() === keepEmail) continue;
    if (!isAllowedEmailDomain(point.normalizedContactPoint, options.allowedEmailDomains)) {
      skippedUnsupported.push(point.normalizedContactPoint);
      continue;
    }
    const outcome = await deleteContactPoint(ctx, point.normalizedContactPoint, {
      ...options,
      contactPointType: 'EMAIL',
    });
    if (outcome.success) deleted.push(point.normalizedContactPoint);
    else failed.push(point.normalizedContactPoint);
  }
  return { deleted, skippedUnsupported, failed };
}
