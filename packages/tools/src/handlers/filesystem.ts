import type {ToolDispatcherOptions, ToolOutput} from '../context';
import {resolveWorkspacePath, OUTSIDE_WORKING_DIRECTORIES_MESSAGE} from '../working-roots';
import {WorkspaceDenied} from '@cosmew/workspace';
import {z} from 'zod';
import {readDescriptor, readInput, suggestReadPath} from '../builtin/read';
import {globDescriptor, globInput, grepDescriptor, grepInput} from '../builtin/search';
import {FileSystemRuntime} from '../runtimes/filesystem';
import type {ToolHandler} from './types';
const rangedReadInput = readInput.extend({force: z.boolean().optional()});
const rangedReadDescriptor = {
  ...readDescriptor,
  description: readDescriptor.description + ' force:true rereads lines and refreshes edit freshness for editable text.',
  inputSchema: {
    ...readDescriptor.inputSchema,
    properties: {...readDescriptor.inputSchema.properties, force: {type: 'boolean'}},
  },
};

const invalid = (name: string): ToolOutput => ({
  status: 'error',
  code: 'INVALID_INPUT',
  content: `Invalid arguments for ${name}.`,
});

export function fileHandlers(options: ToolDispatcherOptions, runtime: FileSystemRuntime): ToolHandler[] {
  return [
    {
      descriptor: runtime.readElision ? rangedReadDescriptor : readDescriptor,
      available: () => true,
      prepare(args) {
        const parsed = (runtime.readElision ? rangedReadInput : readInput).safeParse(args);
        if (!parsed.success) return invalid('read');
        if (
          parsed.data.cursor &&
          (parsed.data.offset !== undefined ||
            parsed.data.limit !== undefined ||
            parsed.data.column !== undefined ||
            ('force' in parsed.data && parsed.data.force !== undefined))
        )
          return invalid('read');
        if (parsed.data.column !== undefined && ((parsed.data.offset ?? 1) < 1 || (parsed.data.limit ?? 1) !== 1))
          return invalid('read');
        let file;
        try {
          file = resolveWorkspacePath(options, parsed.data.path);
        } catch (error) {
          // Did-you-mean (ADR 0041): one readable workspace path, checked against the read policy.
          if (
            error instanceof WorkspaceDenied &&
            (error.reason === 'not-found' || error.reason === 'outside-workspace')
          ) {
            const suggestion = suggestReadPath(
              options.workspace,
              parsed.data.path,
              options.stateDirectory,
              options.readPolicy,
            );
            if (suggestion)
              return error.reason === 'not-found'
                ? {
                    status: 'error',
                    code: 'NOT_FOUND',
                    content: `File not found: ${parsed.data.path}. Did you mean ${suggestion}?`,
                  }
                : {
                    status: 'denied',
                    code: 'DENIED',
                    content: `${OUTSIDE_WORKING_DIRECTORIES_MESSAGE} Did you mean ${suggestion} (inside the workspace)?`,
                  };
          }
          throw error;
        }
        return {
          kind: 'read',
          file,
          execute: (signal, _output, _event, callId, verification, readVisibility) => {
            const outcome = runtime.read(file, parsed.data, callId, signal, verification?.qaReadPaths, readVisibility);
            if (!outcome.ok)
              return {
                status: 'error',
                code: outcome.code,
                target: file.relative,
                content:
                  outcome.message ??
                  (outcome.code === 'BINARY_FILE'
                    ? `${file.relative} looks like a binary file and was not read.`
                    : `${file.relative} is larger than 8 MiB and was not read.`),
              };
            return {
              status: 'ok',
              content: outcome.content,
              target: file.relative,
              truncated: outcome.truncated || undefined,
              archiveReadProjection: outcome.archiveReadProjection,
              ...(outcome.readCursor ? {readCursor: outcome.readCursor} : {}),
              ...(outcome.attachments ? {attachments: outcome.attachments} : {}),
            };
          },
        };
      },
    },
    {
      descriptor: globDescriptor,
      available: () => true,
      prepare(args) {
        const parsed = globInput.safeParse(args);
        if (!parsed.success) return invalid('glob');
        const file = resolveWorkspacePath(options, parsed.data.path ?? '.');
        if (file.kind !== 'directory')
          return {
            status: 'error',
            code: 'NOT_A_DIRECTORY',
            content: `${file.relative} is not a directory.`,
            target: file.relative,
          };
        return {
          kind: 'search',
          file,
          reason: 'listing',
          execute: () => {
            const outcome = runtime.glob(file, parsed.data);
            return {
              status: 'ok',
              content: outcome.content,
              target: file.relative,
              truncated: outcome.truncated || undefined,
            };
          },
        };
      },
    },
    {
      descriptor: grepDescriptor,
      available: () => true,
      prepare(args) {
        const parsed = grepInput.safeParse(args);
        if (!parsed.success) return invalid('grep');
        const file = resolveWorkspacePath(options, parsed.data.path ?? '.');
        // A single file is searchable like ripgrep/Claude Code; its content read is still authorized per file.
        if (file.kind !== 'directory' && file.kind !== 'file')
          return {
            status: 'error',
            code: 'NOT_A_DIRECTORY',
            content: `${file.relative} is not a directory or file.`,
            target: file.relative,
          };
        return {
          kind: 'search',
          file,
          reason: 'search-skips-secrets',
          execute: (signal, _output, _event, _id, verification) =>
            runtime.grep(file, parsed.data, signal, verification?.qaReadPaths),
        };
      },
    },
  ];
}
