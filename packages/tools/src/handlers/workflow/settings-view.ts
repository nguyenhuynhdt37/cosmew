import {z} from 'zod';
import {SETTINGS_VIEW_SECTIONS, type SettingsViewSection} from '../../context/types';
import type {ToolHandler} from '../types';

const schema = z.strictObject({section: z.enum(SETTINGS_VIEW_SECTIONS)});

export function settingsViewHandler(read: (section: SettingsViewSection) => object): ToolHandler {
  return {
    descriptor: {
      name: 'inspect_settings',
      capability: 'agent.state',
      parallel: true,
      description:
        'Read safe effective settings without raw config or server calls. mcp shows names, executables and status; direct users to /mcp to manage or /mcp add to set up.',
      inputSchema: {
        type: 'object',
        properties: {section: {type: 'string', enum: [...SETTINGS_VIEW_SECTIONS]}},
        required: ['section'],
        additionalProperties: false,
      },
    },
    available: () => true,
    prepare(input) {
      const parsed = schema.safeParse(input);
      if (!parsed.success)
        return {
          status: 'error',
          code: 'INVALID_INPUT',
          content: 'Choose a settings section: mcp, model, appearance or permissions.',
        };
      const {section} = parsed.data;
      return {
        kind: 'settings-read',
        section,
        execute(signal) {
          signal?.throwIfAborted();
          return {status: 'ok', target: section, content: JSON.stringify(read(section))};
        },
      };
    },
  };
}
