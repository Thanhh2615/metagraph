import { isRecord, readString } from '../../core/utils/guard.js';
import { type DomainCallOptions, type DomainContext, readPath, requireNonEmpty, toExecuteOptions } from '../_shared/context.js';
import { createClientMutationId } from '../_shared/text.js';
import { encodeAppCollectionToken, encodeAppSectionToken, resolveActorId } from './profile.js';
import type { HubEntry, MutationOutcome, UpdateEducationOptions, UpdateWorkOptions } from './types.js';

const ABOUT_SECTION_ID = '2327158227';
const ABOUT_COLLECTION_ID = '202';

/** Searches eligible work or school hub entities via `account.profileHubsTypeahead`. */
export async function searchProfileHubs(
  ctx: DomainContext,
  section: 'WORK_HISTORY' | 'HIGH_SCHOOL' | 'COLLEGE',
  query: string,
  options?: DomainCallOptions,
): Promise<HubEntry[]> {
  const cleanQuery = requireNonEmpty(query, 'query');
  const res = await ctx.executor.execute<unknown>(
    'account.profileHubsTypeahead',
    { section, query: cleanQuery, first: 10, photo_size: 50 },
    toExecuteOptions(options),
  );
  const rawNodes = readPath(res.raw.mergedData, ['viewer.eligible_hubs.nodes']) ?? readPath(res.data, ['nodes']);
  if (!Array.isArray(rawNodes)) return [];
  const entries: HubEntry[] = [];
  for (const node of rawNodes) {
    if (!isRecord(node)) continue;
    const id = readString(node, 'id');
    const name = readString(node, 'name');
    if (id !== undefined && name !== undefined) entries.push({ id, name });
  }
  return entries;
}

/** Saves a work experience entry via hub lookup + `account.saveWorkExperience`. */
export async function updateWorkExperience(
  ctx: DomainContext,
  employerQuery: string,
  options?: UpdateWorkOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const cleanEmployer = requireNonEmpty(employerQuery, 'employerQuery');
  const firstHub = options?.employerId === undefined
    ? (await searchProfileHubs(ctx, 'WORK_HISTORY', cleanEmployer, options))[0]
    : undefined;
  const employerId = options?.employerId ?? firstHub?.id ?? '';
  const employerName = employerId.length === 0 ? cleanEmployer : '';
  const res = await ctx.executor.execute<unknown>(
    'account.saveWorkExperience',
    {
      collectionToken: encodeAppCollectionToken(actorId, ABOUT_SECTION_ID, ABOUT_COLLECTION_ID),
      input: {
        description: options?.description ?? '',
        employer_id: employerId,
        employer_name: employerName,
        end_date: {},
        is_current: options?.isCurrent ?? true,
        location_id: options?.locationId ?? '',
        mutation_surface: 'PROFILE',
        position_id: options?.positionId ?? '',
        position_name: options?.positionName ?? '',
        privacy: { allow: [], base_state: 'EVERYONE', deny: [], tag_expansion_state: 'UNSPECIFIED' },
        start_date: {},
        actor_id: actorId,
        client_mutation_id: createClientMutationId(),
      },
      scale: 1,
      sectionToken: encodeAppSectionToken(actorId, ABOUT_SECTION_ID),
      useDefaultActor: false,
    },
    toExecuteOptions(options),
  );
  const saved = readPath(res.raw.mergedData, ['work_experience_save.work_experience']) ?? res.data;
  return { success: saved !== undefined && saved !== null, data: saved, raw: res.raw };
}

/** Saves a high school or college education entry via hub lookup + `account.saveEducationExperience`. */
export async function updateEducationExperience(
  ctx: DomainContext,
  schoolQuery: string,
  options?: UpdateEducationOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const cleanSchool = requireNonEmpty(schoolQuery, 'schoolQuery');
  const schoolType = options?.schoolType ?? 'college';
  const hubSection = schoolType === 'hs' ? 'HIGH_SCHOOL' : 'COLLEGE';
  const firstHub = options?.schoolId === undefined
    ? (await searchProfileHubs(ctx, hubSection, cleanSchool, options))[0]
    : undefined;
  const schoolId = options?.schoolId ?? firstHub?.id ?? '';
  const schoolName = options?.schoolName ?? firstHub?.name ?? cleanSchool;

  const res = await ctx.executor.execute<unknown>(
    'account.saveEducationExperience',
    {
      collectionToken: encodeAppCollectionToken(actorId, ABOUT_SECTION_ID, ABOUT_COLLECTION_ID),
      input: {
        ...(schoolType === 'college'
          ? { concentrations: [{ id: '', name: '' }], degree_name: options?.degreeName ?? '' }
          : {}),
        description: options?.description ?? '',
        end: {},
        has_graduated: options?.hasGraduated ?? true,
        mutation_surface: 'PROFILE',
        privacy: { allow: [], base_state: 'EVERYONE', deny: [], tag_expansion_state: 'UNSPECIFIED' },
        school_id: schoolId,
        school_name: schoolName,
        school_type: schoolType,
        start: {},
        actor_id: actorId,
        client_mutation_id: createClientMutationId(),
      },
      scale: 1,
      sectionToken: encodeAppSectionToken(actorId, ABOUT_SECTION_ID),
      useDefaultActor: false,
    },
    toExecuteOptions(options),
  );
  const saved = readPath(res.raw.mergedData, ['education_experience_save.education_experience']) ?? res.data;
  return { success: saved !== undefined && saved !== null, data: saved, raw: res.raw };
}

/** Updates the active account UI locale via `account.updateLanguageLocale`. */
export async function updateLanguageLocale(
  ctx: DomainContext,
  locale: string,
  options?: DomainCallOptions,
): Promise<boolean> {
  const cleanLocale = requireNonEmpty(locale, 'locale');
  const res = await ctx.executor.execute<unknown>(
    'account.updateLanguageLocale',
    { locale: cleanLocale, referrer: 'WWW_NAVBAR', fallback_locale: null },
    toExecuteOptions(options),
  );
  const direct = isRecord(res.data) && res.data['success'] === true;
  const nested = readPath(res.raw.mergedData, ['updateLanguageLocale.success']) === true;
  return direct || nested;
}
