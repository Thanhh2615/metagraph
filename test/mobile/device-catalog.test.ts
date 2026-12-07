import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import {
  generateMobileUserAgent,
  loadDeviceCatalog,
  pickRandomDevice,
} from '../../src/mobile/device-catalog.js';
import { DEFAULT_MOBILE_PROFILE, mergeMobileProfile } from '../../src/mobile/profile.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SAMPLE_CATALOG_PATH = join(PACKAGE_ROOT, 'registry', 'mobile', 'device-profiles.json');

const tempDirs: string[] = [];

async function createTempFile(fileName: string, content: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'metagraph-mobile-catalog-'));
  tempDirs.push(dir);
  const fullPath = join(dir, fileName);
  await writeFile(fullPath, content, 'utf8');
  return fullPath;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('mobile device-catalog', () => {
  it('lazily loads the 5-device neutral sample catalog from disk', async () => {
    const catalog = await loadDeviceCatalog(SAMPLE_CATALOG_PATH);
    expect(catalog).toHaveLength(5);
    expect(catalog[0]).toEqual({
      countrySimBrands: null,
      brand: 'PixelLabs',
      model: 'PL-701',
    });
    expect(catalog[1]?.countrySimBrands).toEqual(['NorthTel', 'ClearWave']);
  });

  it('rejects missing, malformed, empty, or invalid device catalogs with validation error', async () => {
    await expect(loadDeviceCatalog(join(tmpdir(), 'does-not-exist-devices.json'))).rejects.toMatchObject({
      name: 'MetaGraphError',
      category: 'validation',
    });

    const badJson = await createTempFile('bad.json', '{not-json');
    await expect(loadDeviceCatalog(badJson)).rejects.toBeInstanceOf(MetaGraphError);

    const emptyCatalog = await createTempFile('empty.json', '[]');
    await expect(loadDeviceCatalog(emptyCatalog)).rejects.toMatchObject({ category: 'validation' });

    const invalidEntry = await createTempFile(
      'invalid.json',
      JSON.stringify([{ countrySimBrands: [123], brand: 'Acme', model: 'X1' }]),
    );
    await expect(loadDeviceCatalog(invalidEntry)).rejects.toMatchObject({ category: 'validation' });
  });

  it('picks deterministic devices using rng and rejects empty catalogs or non-finite rng', async () => {
    const catalog = await loadDeviceCatalog(SAMPLE_CATALOG_PATH);
    expect(pickRandomDevice(catalog, () => 0)).toEqual(catalog[0]);
    expect(pickRandomDevice(catalog, () => 0.45)).toEqual(catalog[2]);
    expect(pickRandomDevice(catalog, () => 0.9999)).toEqual(catalog[4]);
    expect(() => pickRandomDevice([])).toThrow(MetaGraphError);
    expect(() => pickRandomDevice(catalog, () => Number.NaN)).toThrow(MetaGraphError);
  });

  it('generates bracket user-agent parameterized by profile, device SIM brand, and locale', () => {
    const deviceWithCarrier = {
      countrySimBrands: ['NorthTel', 'ClearWave'],
      brand: 'Aurora',
      model: 'AR-120X',
    };
    const defaultUa = generateMobileUserAgent(deviceWithCarrier, DEFAULT_MOBILE_PROFILE, 'en_GB');
    expect(defaultUa).toBe(
      '[APPN/APP_CLIENT;APPV/100.0.0.1.0;APPBV/100000001;APPDM/{density=3,width=1080,height=1920};APPLC/en_GB;APPRV/0;APPCR/NorthTel;APPMF/Aurora;APPBD/Aurora;APPPN/com.example.app;APPDV/AR-120X;APPSV/13;APPOP/1;APPCA/x86_64:arm64-v8a;]',
    );

    const customProfile = mergeMobileProfile({
      clientName: 'CUSTOM_APP',
      packageName: 'org.demo.mobile',
      apiVersion: '200.1.2.3.4',
      defaultCarrier: 'DemoTel',
    });
    const nullCarrierDevice = { countrySimBrands: null, brand: 'Vertex', model: 'VX-900' };
    const customUa = generateMobileUserAgent(nullCarrierDevice, customProfile);
    expect(customUa).toContain('APPN/CUSTOM_APP;');
    expect(customUa).toContain('APPV/200.1.2.3.4;');
    expect(customUa).toContain('APPLC/en_US;');
    expect(customUa).toContain('APPCR/DemoTel;');
    expect(customUa).toContain('APPPN/org.demo.mobile;');
    expect(customUa).toContain('APPDV/VX-900;');
  });
});
