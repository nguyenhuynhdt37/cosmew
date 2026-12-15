import type highlighter from 'highlight.js';
import {fgHex} from '../../theme/ansi';
import type {ThemeEngine} from '../../theme/engine';
import type {ThemeTokens} from '@cosmew/contracts';
import {renderCache} from '../primitives/render-cache';
const highlights = renderCache<string, string>(128, {
  maxWeight: 2 * 1024 * 1024,
  weight: (key, rendered) => (key.length + rendered.length) * 2,
});

// Aliases from the pinned highlight.js language registry. Loading the full
// registry to resolve an alias would load every grammar before the first fence.
const aliases = new Map(
  `actionscript as
angelscript asc
apache apacheconf
applescript osascript
arduino ino
armasm arm
xml html xhtml rss atom xjb xsd xsl plist wsf svg
asciidoc adoc
autohotkey ahk
axapta x++
bash sh zsh
brainfuck bf
c h
cpp cc c++ h++ hpp hh hxx cxx
capnproto capnp
clean icl dcl
clojure clj
cmake cmake.in
coffeescript coffee cson iced
cos cls
crmsh crm pcmk
crystal cr
csharp cs c#
markdown md mkdown mkd
delphi dpr dfm pas pascal freepascal lazarus lpr lfm
diff patch
django jinja
dns bind zone
dockerfile docker
dos bat batch cmd
dust dst
ruby rb gemspec podspec thor irb
erlang erl
excel xlsx xls
fortran f90 f95
fsharp fs
gams gms
gauss gss
gcode nc
gherkin feature
go golang
handlebars hbs html.hbs html.handlebars htmlbars
haskell hs
haxe hx
http https
hy hylang
inform7 i7
ini toml
java jsp
javascript js jsx mjs cjs
jboss-cli wildfly-cli
kotlin kt kts
livescript ls
lasso lassoscript
latex tex
makefile mk mak make
mathematica mma wl
mercury m moo
mipsasm mips
perl pl pm
moonscript moon
nginx nginxconf
nix nixos
objectivec mm objc obj-c obj-c++ objective-c++
sml ml
openscad scad
pf pf.conf
pgsql postgres postgresql
php php3 php4 php5 php6 php7 php8
plaintext text txt
powershell ps ps1
puppet pp
purebasic pb pbi
python py gyp ipython
python-repl pycon
q k kdb
qml qt
reasonml re
roboconf graph instances
routeros mikrotik
rust rs
scilab sci
shell console
smalltalk st
sql mysql oracle sql_more
stan stanfuncs
stata do ado
step21 p21 step stp
stylus styl
yaml yml
tcl tk
twig craftcms
typescript ts tsx
vbnet vb
vbscript vbs
verilog v sv svh
xl tao
xquery xpath xq
zephir zep`
    .split('\n')
    .flatMap(line => {
      const [language, ...names] = line.split(' ');
      return names.map(name => [name, language!] as const);
    }),
);

let engine: typeof highlighter | undefined;
const known = new Set<string>();
const embedded = new Map<string, string[]>([
  ['xml', ['javascript', 'css']],
  ['javascript', ['xml', 'css']],
  ['typescript', ['xml', 'css']],
  ['markdown', ['xml']],
  ['php', ['xml']],
  ['shell', ['bash']],
  ['handlebars', ['xml']],
  ['django', ['xml']],
  ['twig', ['xml']],
]);
const bundledLanguages: Readonly<Record<string, () => unknown>> = {
  bash: () => require('highlight.js/lib/languages/bash'),
  c: () => require('highlight.js/lib/languages/c'),
  clojure: () => require('highlight.js/lib/languages/clojure'),
  cmake: () => require('highlight.js/lib/languages/cmake'),
  coffeescript: () => require('highlight.js/lib/languages/coffeescript'),
  cpp: () => require('highlight.js/lib/languages/cpp'),
  csharp: () => require('highlight.js/lib/languages/csharp'),
  css: () => require('highlight.js/lib/languages/css'),
  dart: () => require('highlight.js/lib/languages/dart'),
  diff: () => require('highlight.js/lib/languages/diff'),
  django: () => require('highlight.js/lib/languages/django'),
  dockerfile: () => require('highlight.js/lib/languages/dockerfile'),
  dos: () => require('highlight.js/lib/languages/dos'),
  elixir: () => require('highlight.js/lib/languages/elixir'),
  elm: () => require('highlight.js/lib/languages/elm'),
  erlang: () => require('highlight.js/lib/languages/erlang'),
  fortran: () => require('highlight.js/lib/languages/fortran'),
  fsharp: () => require('highlight.js/lib/languages/fsharp'),
  go: () => require('highlight.js/lib/languages/go'),
  gradle: () => require('highlight.js/lib/languages/gradle'),
  groovy: () => require('highlight.js/lib/languages/groovy'),
  handlebars: () => require('highlight.js/lib/languages/handlebars'),
  haskell: () => require('highlight.js/lib/languages/haskell'),
  http: () => require('highlight.js/lib/languages/http'),
  ini: () => require('highlight.js/lib/languages/ini'),
  java: () => require('highlight.js/lib/languages/java'),
  javascript: () => require('highlight.js/lib/languages/javascript'),
  json: () => require('highlight.js/lib/languages/json'),
  kotlin: () => require('highlight.js/lib/languages/kotlin'),
  latex: () => require('highlight.js/lib/languages/latex'),
  less: () => require('highlight.js/lib/languages/less'),
  lisp: () => require('highlight.js/lib/languages/lisp'),
  lua: () => require('highlight.js/lib/languages/lua'),
  makefile: () => require('highlight.js/lib/languages/makefile'),
  markdown: () => require('highlight.js/lib/languages/markdown'),
  matlab: () => require('highlight.js/lib/languages/matlab'),
  nginx: () => require('highlight.js/lib/languages/nginx'),
  nix: () => require('highlight.js/lib/languages/nix'),
  objectivec: () => require('highlight.js/lib/languages/objectivec'),
  ocaml: () => require('highlight.js/lib/languages/ocaml'),
  perl: () => require('highlight.js/lib/languages/perl'),
  pgsql: () => require('highlight.js/lib/languages/pgsql'),
  php: () => require('highlight.js/lib/languages/php'),
  plaintext: () => require('highlight.js/lib/languages/plaintext'),
  powershell: () => require('highlight.js/lib/languages/powershell'),
  properties: () => require('highlight.js/lib/languages/properties'),
  protobuf: () => require('highlight.js/lib/languages/protobuf'),
  python: () => require('highlight.js/lib/languages/python'),
  r: () => require('highlight.js/lib/languages/r'),
  ruby: () => require('highlight.js/lib/languages/ruby'),
  rust: () => require('highlight.js/lib/languages/rust'),
  scala: () => require('highlight.js/lib/languages/scala'),
  scheme: () => require('highlight.js/lib/languages/scheme'),
  scss: () => require('highlight.js/lib/languages/scss'),
  shell: () => require('highlight.js/lib/languages/shell'),
  sql: () => require('highlight.js/lib/languages/sql'),
  stylus: () => require('highlight.js/lib/languages/stylus'),
  swift: () => require('highlight.js/lib/languages/swift'),
  tcl: () => require('highlight.js/lib/languages/tcl'),
  thrift: () => require('highlight.js/lib/languages/thrift'),
  typescript: () => require('highlight.js/lib/languages/typescript'),
  vala: () => require('highlight.js/lib/languages/vala'),
  vbnet: () => require('highlight.js/lib/languages/vbnet'),
  verilog: () => require('highlight.js/lib/languages/verilog'),
  vhdl: () => require('highlight.js/lib/languages/vhdl'),
  vim: () => require('highlight.js/lib/languages/vim'),
  x86asm: () => require('highlight.js/lib/languages/x86asm'),
  xml: () => require('highlight.js/lib/languages/xml'),
  yaml: () => require('highlight.js/lib/languages/yaml'),
};

export const BUNDLED_HIGHLIGHT_LANGUAGES: readonly string[] = Object.freeze(Object.keys(bundledLanguages));

function loadLanguage(language: string): boolean {
  if (known.has(language)) return !!engine?.getLanguage(language);
  // Fence labels are model output. Resolve only bundled or package language modules.
  if (!/^[a-z0-9_-]+$/.test(language)) return false;
  try {
    const loader = Object.hasOwn(bundledLanguages, language) ? bundledLanguages[language] : undefined;
    const grammar = loader ? loader() : require(`highlight.js/lib/languages/${language}`);
    engine ??= require('highlight.js/lib/core');
    engine!.registerLanguage(language, grammar as Parameters<typeof highlighter.registerLanguage>[1]);
    known.add(language);
    for (const child of embedded.get(language) ?? []) loadLanguage(child);
    return true;
  } catch {
    return false;
  }
}

export function hasHighlightLanguage(lang: string): boolean {
  if (!lang) return false;
  const label = lang.toLowerCase();
  return loadLanguage(aliases.get(label) ?? label);
}

const entities = {'&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'"} as const;
function paintTokens(html: string, colors: Readonly<Record<string, string>>): string {
  const stack: (string | undefined)[] = [];
  const reset = '\x1b[39m';
  let result = '';
  let last = 0;
  const append = (end: number) => {
    if (end === last) return;
    const text = html
      .slice(last, end)
      .replace(/&(?:amp|lt|gt|quot|#x27);/g, match => entities[match as keyof typeof entities]);
    const color = stack.at(-1);
    result += color ? color + text.replaceAll('\n', `${reset}\n${color}`) + reset : text;
  };
  // The engine escapes source text and emits only nested span tags.
  for (const match of html.matchAll(/<span class="([^"]*)">|<\/span>/g)) {
    append(match.index);
    if (match[1] === undefined) stack.pop();
    else {
      const token = /(?:^| )hljs-(\w+)/.exec(match[1])?.[1];
      stack.push((token && Object.hasOwn(colors, token) ? colors[token] : undefined) ?? stack.at(-1));
    }
    last = match.index + match[0].length;
  }
  append(html.length);
  return result;
}

export interface HighlightTheme {
  colors: boolean;
  syntaxHighlighting: boolean;
  engine: ThemeEngine;
  tokens: ThemeTokens;
}
export function highlightedCode(source: string, lang: string, theme: HighlightTheme): string {
  if (!theme.colors || !theme.syntaxHighlighting || !lang) return source;
  const label = lang.toLowerCase();
  const language = aliases.get(label) ?? label;
  if (!loadLanguage(language)) return source;
  const key = JSON.stringify([
    lang,
    theme.engine.colorCapability,
    theme.tokens.syntaxKeyword,
    theme.tokens.syntaxString,
    theme.tokens.syntaxComment,
    theme.tokens.syntaxFunction,
    theme.tokens.info,
    source,
  ]);
  return highlights(key, () => {
    const paint = (color: string) => fgHex(color, theme.engine.colorCapability);
    const keyword = paint(theme.tokens.syntaxKeyword);
    const fn = paint(theme.tokens.syntaxFunction);
    const colors = {
      keyword,
      literal: keyword,
      variable: keyword,
      string: paint(theme.tokens.syntaxString),
      comment: paint(theme.tokens.syntaxComment),
      built_in: fn,
      attr: fn,
      attribute: fn,
      section: fn,
      title: fn,
      number: paint(theme.tokens.info),
    };
    try {
      return paintTokens(engine!.highlight(source, {language, ignoreIllegals: true}).value, colors);
    } catch {
      return source;
    }
  });
}

/**
 * An open fence is provisional: highlight at geometric checkpoints and append
 * the new suffix as plain text between them. This bounds total highlighting
 * work by the final source length, including long multiline strings/comments.
 * Closing the fence always highlights the exact full source.
 */
export function createCodeHighlighter(render = highlightedCode) {
  let prefix = '';
  let painted = '';
  let appearance = '';
  return (source: string, lang: string, theme: HighlightTheme, provisional = false): string => {
    const key = [
      lang,
      theme.colors,
      theme.syntaxHighlighting,
      theme.engine.colorCapability,
      theme.tokens.syntaxKeyword,
      theme.tokens.syntaxString,
      theme.tokens.syntaxComment,
      theme.tokens.syntaxFunction,
      theme.tokens.info,
    ].join('|');
    if (key !== appearance || !source.startsWith(prefix)) {
      prefix = '';
      painted = '';
      appearance = key;
    }
    if (provisional && source.length < Math.max(128, prefix.length * 2)) return painted + source.slice(prefix.length);
    if (source !== prefix || !provisional) {
      prefix = source;
      painted = render(source, lang, theme);
    }
    return painted;
  };
}
