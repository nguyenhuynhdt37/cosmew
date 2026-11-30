import {z} from 'zod';
import {SETTINGS_VIEW_SECTIONS, type SettingsViewSection} from '../context';
import type {ToolHandler} from './types';

const schema = z.strictObject({section: z.enum(SETTINGS_VIEW_SECTIONS)});

export function settingsViewHandler(read: (section: SettingsViewSection) => object): ToolHandler {
  return {
    descriptor: {
      name: 'inspect_settings',
      capability: 'agent.state',
      parallel: true,
      description:
        'Read a safe summary of effective Cosmew settings. Use section "mcp" to check server names, local executables and connection state. Tell the user to use /mcp to manage servers or /mcp add to open setup. Does not read raw configuration or contact a server.',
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
