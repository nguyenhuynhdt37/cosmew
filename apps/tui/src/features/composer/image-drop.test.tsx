/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {join, relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {FutrynError, MAX_ATTACHMENT_BYTES} from '@cosmew/contracts';
import type {ImageAttachmentInput} from '@cosmew/sdk';
import {dialogFixture, selection} from '../../testing/dialog-fixture';
import {
  extractDroppedImagePaths,
  looksLikeImageDrop,
  readDroppedImageFile,
  readDroppedImages,
} from '../../platform/image-drop';
import {renderSolid, type SolidRender} from '../../testing/render-solid';
import {waitForCondition} from '../../testing/wait';
import {ComposerView} from './main';
import {useComposer, type ComposerController, type ComposerOptions} from './hooks/use-composer';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aV0sAAAAASUVORK5CYII=';
const JPEG =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP7//2Q==';
const PNG_INPUT = {mediaType: 'image/png' as const, data: PNG, name: 'shot.png'};
const PREPARED_PNG = {mime: 'image/png' as const, data: PNG, name: 'shot.png'};

async function withImages(check: (root: string, png: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-image-drop-'));
  try {
    const png = join(root, 'shot.png');
    writeFileSync(png, Buffer.from(PNG, 'base64'));
    await check(root, png);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

test('extracts image tokens with exact source spans and preserves the input pending validation', () => {
  const text =
    '/tmp/shot.PNG ~/Desktop/shot.jpg\n' +
    String.raw`/tmp/My\ Shot\ \(1\).png` +
    ' \'/tmp/My Shot.png\' "/tmp/shot.webp" file:///tmp/My%20Shot.gif explain this error';
  const {candidates, remainingText} = extractDroppedImagePaths(text);
  expect(
    candidates.map(({raw, path, start, end}) => {
      expect(text.slice(start, end)).toBe(raw);
      return path;
    }),
  ).toEqual([
    '/tmp/shot.PNG',
    '~/Desktop/shot.jpg',
    '/tmp/My Shot (1).png',
    '/tmp/My Shot.png',
    '/tmp/shot.webp',
    '/tmp/My Shot.gif',
  ]);
  expect(remainingText).toBe(text);
  expect(looksLikeImageDrop(text)).toBe(true);
});

test('ordinary text, non-image paths and nonlocal URIs do not become candidates', () => {
  const text = '/tmp/doc.docx /tmp/app.ts shot.png https://example.test/shot.png /tmp/file.png.bak';
  expect(looksLikeImageDrop(text)).toBe(false);
  expect(extractDroppedImagePaths(text)).toEqual({candidates: [], remainingText: text});
  const uris = 'file://example.test/tmp/shot.png file:///tmp/%ZZ.png file:///tmp/%2Fshot.png';
  expect(extractDroppedImagePaths(uris)).toEqual({candidates: [], remainingText: uris});
});

test('reads real PNG and JPEG files through raw, escaped, quoted and URI paths', async () => {
  await withImages(async (root, png) => {
    const escapedPath = join(root, 'My Shot (1).png');
    const spacedPath = join(root, 'My Shot.png');
    const jpeg = join(root, 'other.JPEG');
    writeFileSync(escapedPath, Buffer.from(PNG, 'base64'));
    writeFileSync(spacedPath, Buffer.from(PNG, 'base64'));
    writeFileSync(jpeg, Buffer.from(JPEG, 'base64'));
    const escaped = escapedPath.replace(/[ ()]/g, '\\$&');
    const text = [png, escaped, "'" + spacedPath + "'", '"' + jpeg + '"', pathToFileURL(spacedPath).href].join('\n ');
    expect(await readDroppedImages(text)).toEqual({
      images: [
        PNG_INPUT,
        {mediaType: 'image/png', data: PNG, name: 'My Shot (1).png'},
        {mediaType: 'image/png', data: PNG, name: 'My Shot.png'},
        {mediaType: 'image/jpeg', data: JPEG, name: 'other.JPEG'},
        {mediaType: 'image/png', data: PNG, name: 'My Shot.png'},
      ],
      remainingText: '',
    });
    expect(readDroppedImageFile('~/' + relative(homedir(), png))).toEqual(PNG_INPUT);
  });
});

test('sniffs GIF and WebP bytes independently of the extension', async () => {
  await withImages(async root => {
    const file = join(root, 'different.png');
    for (const [signature, mime] of [
      ['GIF87a', 'image/gif'],
      ['GIF89a', 'image/gif'],
      ['RIFF\0\0\0\0WEBP', 'image/webp'],
    ] as const) {
      const data = Buffer.from(signature, 'latin1');
      writeFileSync(file, data);
      expect(readDroppedImageFile(file)).toEqual({
        mediaType: mime,
        data: data.toString('base64'),
        name: 'different.png',
      });
    }
  });
});

test('strips only valid images from mixed text and leaves missing, fake and symlink paths intact', async () => {
  await withImages(async (root, png) => {
    const fake = join(root, 'fake.png');
    const missing = join(root, 'missing.gif');
    const doc = join(root, 'doc.docx');
    const symlink = join(root, 'link.png');
    writeFileSync(fake, 'not a PNG');
    writeFileSync(doc, Buffer.from(PNG, 'base64'));
    symlinkSync(png, symlink);
    const result = await readDroppedImages(png + ' explain this UI bug\n' + [fake, missing, doc, symlink].join(' '));
    expect(result).toEqual({
      images: [PNG_INPUT],
      remainingText: 'explain this UI bug\n' + [fake, missing, doc, symlink].join(' '),
    });
    expect(readDroppedImageFile(fake)).toBeUndefined();
    expect(readDroppedImageFile(symlink)).toBeUndefined();
  });
});

test('reports oversize files and preserves paths beyond the eight-image limit', async () => {
  await withImages(async (root, png) => {
    const large = join(root, 'large.png');
    writeFileSync(large, Buffer.from(PNG, 'base64'));
    truncateSync(large, MAX_ATTACHMENT_BYTES + 1);
    const result = await readDroppedImages([large, ...Array<string>(8).fill(png), png].join(' '));
    expect(result.images).toHaveLength(8);
    expect(result.remainingText).toBe(large + ' ' + png);
    expect(result.rejected).toBe('A dropped image exceeds 20 MiB.');
  });
});

async function mount(options: Partial<ComposerOptions> = {}, fixture = dialogFixture()) {
  let composer!: ComposerController;
  function Harness() {
    composer = useComposer({onSubmit: () => {}, onReadDroppedImages: readDroppedImages, ...options});
    return <ComposerView controller={composer} width={80} />;
  }
  const view = await renderSolid(() => <Harness />, {client: fixture.client});
  return {view, composer, client: fixture.client};
}

async function bracketedPaste(view: SolidRender, text: string) {
  await view.mockInput.pasteBracketedText(text);
  await view.flush();
}

test('bracketed paste attaches an image chip and keeps only the remaining prompt text', async () => {
  await withImages(async (_root, png) => {
    const inputs: ImageAttachmentInput[] = [];
    const fixture = dialogFixture({
      prepareImage: async input => {
        inputs.push(input);
        return PREPARED_PNG;
      },
    });
    const {view, composer} = await mount({}, fixture);
    try {
      await bracketedPaste(view, png);
      expect(inputs).toEqual([PNG_INPUT]);
      expect(view.frame()).toContain('[Image #1]');
      expect(composer.content).toBe('');
      expect(composer.notice).toBe('Attached 1 image.');
      await bracketedPaste(view, png + ' ' + png + ' explain this UI bug');
      expect(view.frame()).toContain('[Image #3]');
      expect(composer.content).toBe('explain this UI bug');
      expect(composer.notice).toBe('Attached 2 images.');
    } finally {
      await view.unmount();
    }
  });
});

test('bracketed paste keeps missing image paths as ordinary draft text', async () => {
  await withImages(async root => {
    const {view, composer, client} = await mount();
    try {
      const missing = join(root, 'missing.png');
      await bracketedPaste(view, missing);
      expect(composer.content).toBe(missing);
      expect(client.imageAttachments()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });
});

test('an oversized drop reports the file limit and keeps the path in the draft', async () => {
  await withImages(async (_root, png) => {
    truncateSync(png, MAX_ATTACHMENT_BYTES + 1);
    const {view, composer, client} = await mount();
    try {
      await bracketedPaste(view, png);
      expect(composer.content).toBe(png);
      expect(composer.notice).toBe('A dropped image exceeds 20 MiB.');
      expect(client.imageAttachments()).toEqual([]);
    } finally {
      await view.unmount();
    }
  });
});

test('typing image paths and pasting while busy skip image detection', async () => {
  await withImages(async (_root, png) => {
    let reads = 0;
    const onReadDroppedImages = (text: string) => {
      reads++;
      return readDroppedImages(text);
    };
    const idle = await mount({onReadDroppedImages});
    try {
      for (const char of '/tmp/shot.png') await idle.view.press(char);
      expect(idle.composer.content).toBe('/tmp/shot.png');
      expect(reads).toBe(0);
    } finally {
      await idle.view.unmount();
    }
    const {view, composer, client} = await mount({busy: true, onReadDroppedImages, initialValue: 'keep this '});
    try {
      await bracketedPaste(view, png);
      expect(composer.content).toBe('keep this ' + png);
      expect(client.imageAttachments()).toEqual([]);
      expect(reads).toBe(0);
    } finally {
      await view.unmount();
    }
  });
});

test('Enter waits for a pending drop and attachment errors preserve the pasted paths', async () => {
  await withImages(async (_root, png) => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    let attempts = 0;
    const fixture = dialogFixture({
      prepareImage: async () => {
        if (++attempts === 1) {
          await pending;
          return PREPARED_PNG;
        }
        throw new FutrynError('INVALID_INPUT');
      },
    });
    const sent: string[] = [];
    const {view, composer, client} = await mount(
      {
        initialValue: 'keep this ',
        onSubmit: text => {
          sent.push(text);
        },
      },
      fixture,
    );
    try {
      const text = png + ' ' + png;
      await bracketedPaste(view, text);
      await view.press('\r');
      expect(sent).toEqual([]);
      expect(composer.notice).toBe('Image paste is still being prepared; draft kept.');
      release();
      expect(await waitForCondition(() => (composer.notice.includes('INVALID_INPUT') ? true : undefined), 1000)).toBe(
        true,
      );
      expect(client.imageAttachments()).toHaveLength(1);
      expect(composer.content).toBe('keep this ' + text);
    } finally {
      release();
      await view.unmount();
    }
  });
});

test('switching sessions during a pending file read cancels the attachment', async () => {
  await withImages(async (_root, png) => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    let sessions = 0;
    const fixture = dialogFixture({
      startSession: () => ({id: 'image-drop-session-' + ++sessions, selection, messages: []}),
      prepareImage: async () => PREPARED_PNG,
    });
    fixture.client.createSession();
    const {view, composer, client} = await mount(
      {
        initialValue: 'keep this draft',
        onReadDroppedImages: async text => {
          await pending;
          return readDroppedImages(text);
        },
      },
      fixture,
    );
    try {
      await bracketedPaste(view, png);
      client.createSession();
      release();
      expect(await waitForCondition(() => (composer.notice.includes('session changed') ? true : undefined), 1000)).toBe(
        true,
      );
      expect(client.imageAttachments()).toEqual([]);
      expect(composer.content).toBe('keep this draft');
    } finally {
      release();
      await view.unmount();
    }
  });
});
