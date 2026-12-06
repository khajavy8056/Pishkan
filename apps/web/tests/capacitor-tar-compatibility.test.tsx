import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The CLI is development-only; exercise both code paths that use tar after the
// scoped override without generating or modifying the application's projects.
const require = createRequire(import.meta.url);
const cliRoot = dirname(require.resolve('@capacitor/cli/package.json'));
const { extractTemplate } = require('@capacitor/cli/dist/util/template.js');
const { extractSPMPackageDirectory } = require('@capacitor/cli/dist/util/spm.js');

describe('Capacitor template extraction', () => {
  it('extracts the bundled Android template and iOS SPM template with the patched tar', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pishkan-cap-test-'));
    try {
      const android = join(root, 'android');
      await extractTemplate(join(cliRoot, 'assets', 'android-template.tar.gz'), android);
      expect(await readFile(join(android, 'settings.gradle'), 'utf8')).toContain('app');
      const ios = join(root, 'ios');
      await mkdir(ios);
      await extractSPMPackageDirectory({ ios: { nativeProjectDirAbs: ios, platformDirAbs: ios }, cli: { assetsDirAbs: join(cliRoot, 'assets') } });
      expect(await readFile(join(ios, 'CapApp-SPM', 'Package.swift'), 'utf8')).toContain('Package');
      expect(await readFile(join(ios, 'debug.xcconfig'), 'utf8')).toBeTruthy();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
