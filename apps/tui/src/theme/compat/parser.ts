import {
  FutrynError,
  compatibilityReportSchema,
  hexColorSchema,
  themeIdSchema,
  themeManifestSchema,
} from '@cosmew/contracts';
import {BUILTIN_IDS, convertClaudeDesktopTheme, convertOpenCodeTheme, type ThemeImportResult} from './mapper';

/**
 * Inspect and import a theme from JSON string or parsed object.
 * Supports:
 * 1. Native COSMEW ThemeManifest JSON (`schemaVersion: 1`, `dark`, `light`)
 * 2. OpenCode Theme JSON (`defs` + `theme`)
 * 3. Claude Desktop Themes JSON (`id`, `name`, `bg`, `text`, `accent`, `vars`, etc.)
 */
export function importThemeManifest(
  input: string | unknown,
  options?: {externalCss?: string; hasExternalSceneJs?: boolean; suggestedId?: string},
): ThemeImportResult {
  let parsed: unknown;
  if (typeof input === 'string') {
    if (input.length > 262144) {
      return {
        manifest: null,
        report: compatibilityReportSchema.parse({
          sourceFormat: 'unknown',
          compatible: false,
          convertedProperties: [],
          unsupportedProperties: [],
          warnings: ['Theme input exceeds 256 KiB size limit.'],
          refusedExecutableContent: false,
        }),
      };
    }
    try {
      parsed = JSON.parse(input);
    } catch {
      return {
        manifest: null,
        report: compatibilityReportSchema.parse({
          sourceFormat: 'unknown',
          compatible: false,
          convertedProperties: [],
          unsupportedProperties: [],
          warnings: ['Malformed JSON: unable to parse theme definition.'],
          refusedExecutableContent: false,
        }),
      };
    }
  } else {
    parsed = input;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      manifest: null,
      report: compatibilityReportSchema.parse({
        sourceFormat: 'unknown',
        compatible: false,
        convertedProperties: [],
        unsupportedProperties: [],
        warnings: ['Theme definition must be a JSON object.'],
        refusedExecutableContent: false,
      }),
    };
  }

  const obj = parsed as Record<string, unknown>;

  // Reject any object with prototype pollution or executable script fields
  if (
    Object.prototype.hasOwnProperty.call(obj, '__proto__') ||
    Object.prototype.hasOwnProperty.call(obj, 'constructor') ||
    typeof obj.execute === 'string' ||
    typeof obj.script === 'string'
  ) {
    return {
      manifest: null,
      report: compatibilityReportSchema.parse({
        sourceFormat: 'unknown',
        compatible: false,
        convertedProperties: [],
        unsupportedProperties: ['executable/script fields'],
        warnings: ['Refused theme containing executable or unsafe prototype fields.'],
        refusedExecutableContent: true,
      }),
    };
  }

  // Case 1: Native COSMEW Theme Manifest (`dark` and `light` token objects)
  if (obj.dark && typeof obj.dark === 'object' && obj.light && typeof obj.light === 'object') {
    if (obj.schemaVersion !== undefined && obj.schemaVersion !== 1) {
      return {
        manifest: null,
        report: compatibilityReportSchema.parse({
          sourceFormat: 'futryn',
          compatible: false,
          convertedProperties: [],
          unsupportedProperties: [`schemaVersion=${String(obj.schemaVersion)}`],
          warnings: [
            `Unsupported COSMEW theme schemaVersion "${String(obj.schemaVersion)}"; only version 1 is supported.`,
          ],
          refusedExecutableContent: false,
        }),
      };
    }
    const idCheck = themeIdSchema.safeParse(obj.id);
    if (idCheck.success && BUILTIN_IDS.has(idCheck.data)) {
      return {
        manifest: null,
        report: compatibilityReportSchema.parse({
          sourceFormat: 'futryn',
          compatible: false,
          convertedProperties: [],
          unsupportedProperties: [],
          warnings: [`Theme ID "${idCheck.data}" is reserved by an immutable built-in theme.`],
          refusedExecutableContent: false,
        }),
      };
    }
    const candidate = themeManifestSchema.safeParse({
      ...obj,
      category: 'custom',
      builtIn: false,
      sourceFormat: 'futryn',
    });
    if (!candidate.success) {
      return {
        manifest: null,
        report: compatibilityReportSchema.parse({
          sourceFormat: 'futryn',
          compatible: false,
          convertedProperties: [],
          unsupportedProperties: candidate.error.issues.map(i => `${i.path.join('.')}: ${i.message}`),
          warnings: ['Native COSMEW theme failed strict schema validation.'],
          refusedExecutableContent: false,
        }),
      };
    }
    return {
      manifest: candidate.data,
      report: compatibilityReportSchema.parse({
        sourceFormat: 'futryn',
        compatible: true,
        themeId: candidate.data.id,
        convertedProperties: ['id', 'name', 'dark.*', 'light.*', 'borderStyle', 'wallpaper'],
        unsupportedProperties: [],
        warnings: [],
        refusedExecutableContent: false,
        attribution: candidate.data.attribution ?? 'Native COSMEW Theme v1',
      }),
    };
  }

  // Case 2: OpenCode Theme JSON (`theme` object with dark/light mappings and optional `defs`)
  if (obj.theme && typeof obj.theme === 'object' && !Array.isArray(obj.theme)) {
    return convertOpenCodeTheme(obj, options?.suggestedId);
  }

  // Case 3: Claude Desktop Themes JSON (`bg`, `text`, `accent`)
  if ('bg' in obj || 'text' in obj || 'accent' in obj || 'vars' in obj || 'tagline' in obj) {
    return convertClaudeDesktopTheme(obj, options?.externalCss, options?.hasExternalSceneJs);
  }

  return {
    manifest: null,
    report: compatibilityReportSchema.parse({
      sourceFormat: 'unknown',
      compatible: false,
      convertedProperties: [],
      unsupportedProperties: Object.keys(obj).slice(0, 30),
      warnings: ['Unrecognized theme format. Expected COSMEW v1, OpenCode JSON, or Claude Desktop Themes JSON.'],
      refusedExecutableContent: false,
    }),
  };
}

export function validateHexColor(value: string): string {
  try {
    return hexColorSchema.parse(value);
  } catch {
    throw new FutrynError('INVALID_INPUT');
  }
}
