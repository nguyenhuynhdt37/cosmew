export type RendererBackend = 'ink' | 'native';

/** Selection policy for phase 2; the phase 1 facade still always delegates to Ink. */
export function selectRendererBackend(
  env: Readonly<Record<string, string | undefined>>,
  isTTY: boolean,
): RendererBackend {
  const backend = env.COSMEW_RENDERER;
  return backend === 'ink' || backend === 'native' ? backend : isTTY ? 'native' : 'ink';
}
