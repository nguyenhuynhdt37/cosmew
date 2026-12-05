import type highlighter from 'highlight.js';
import {fgHex, type ThemeEngine} from '../../theme/theme';
import type {ThemeTokens} from '@cosmew/contracts';
import {renderCache} from './render-cache';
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
dos bat cmd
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
htmlbars hbs html.hbs html.handlebars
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
sql_more mysql oracle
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
  ['htmlbars', ['xml']],
  ['django', ['xml']],
  ['twig', ['xml']],
]);
const bundledLanguages: Readonly<Record<string, () => unknown>> = {
  bash: () => require('highlight.js/lib/languages/bash.js'),
  c: () => require('highlight.js/lib/languages/c.js'),
  clojure: () => require('highlight.js/lib/languages/clojure.js'),
  cmake: () => require('highlight.js/lib/languages/cmake.js'),
  coffeescript: () => require('highlight.js/lib/languages/coffeescript.js'),
  cpp: () => require('highlight.js/lib/languages/cpp.js'),
  csharp: () => require('highlight.js/lib/languages/csharp.js'),
  css: () => require('highlight.js/lib/languages/css.js'),
  dart: () => require('highlight.js/lib/languages/dart.js'),
  diff: () => require('highlight.js/lib/languages/diff.js'),
  django: () => require('highlight.js/lib/languages/django.js'),
  dockerfile: () => require('highlight.js/lib/languages/dockerfile.js'),
  dos: () => require('highlight.js/lib/languages/dos.js'),
  elixir: () => require('highlight.js/lib/languages/elixir.js'),
  elm: () => require('highlight.js/lib/languages/elm.js'),
  erlang: () => require('highlight.js/lib/languages/erlang.js'),
  fortran: () => require('highlight.js/lib/languages/fortran.js'),
  fsharp: () => require('highlight.js/lib/languages/fsharp.js'),
  go: () => require('highlight.js/lib/languages/go.js'),
  gradle: () => require('highlight.js/lib/languages/gradle.js'),
  groovy: () => require('highlight.js/lib/languages/groovy.js'),
  handlebars: () => require('highlight.js/lib/languages/handlebars.js'),
  haskell: () => require('highlight.js/lib/languages/haskell.js'),
  http: () => require('highlight.js/lib/languages/http.js'),
  ini: () => require('highlight.js/lib/languages/ini.js'),
  java: () => require('highlight.js/lib/languages/java.js'),
  javascript: () => require('highlight.js/lib/languages/javascript.js'),
  json: () => require('highlight.js/lib/languages/json.js'),
  kotlin: () => require('highlight.js/lib/languages/kotlin.js'),
  latex: () => require('highlight.js/lib/languages/latex.js'),
  less: () => require('highlight.js/lib/languages/less.js'),
  lisp: () => require('highlight.js/lib/languages/lisp.js'),
  lua: () => require('highlight.js/lib/languages/lua.js'),
  makefile: () => require('highlight.js/lib/languages/makefile.js'),
  markdown: () => require('highlight.js/lib/languages/markdown.js'),
  matlab: () => require('highlight.js/lib/languages/matlab.js'),
  nginx: () => require('highlight.js/lib/languages/nginx.js'),
  nix: () => require('highlight.js/lib/languages/nix.js'),
  objectivec: () => require('highlight.js/lib/languages/objectivec.js'),
  ocaml: () => require('highlight.js/lib/languages/ocaml.js'),
  perl: () => require('highlight.js/lib/languages/perl.js'),
  pgsql: () => require('highlight.js/lib/languages/pgsql.js'),
  php: () => require('highlight.js/lib/languages/php.js'),
  plaintext: () => require('highlight.js/lib/languages/plaintext.js'),
  powershell: () => require('highlight.js/lib/languages/powershell.js'),
  properties: () => require('highlight.js/lib/languages/properties.js'),
  protobuf: () => require('highlight.js/lib/languages/protobuf.js'),
  python: () => require('highlight.js/lib/languages/python.js'),
  r: () => require('highlight.js/lib/languages/r.js'),
  ruby: () => require('highlight.js/lib/languages/ruby.js'),
  rust: () => require('highlight.js/lib/languages/rust.js'),
  scala: () => require('highlight.js/lib/languages/scala.js'),
  scheme: () => require('highlight.js/lib/languages/scheme.js'),
  scss: () => require('highlight.js/lib/languages/scss.js'),
  shell: () => require('highlight.js/lib/languages/shell.js'),
  sql: () => require('highlight.js/lib/languages/sql.js'),
  stylus: () => require('highlight.js/lib/languages/stylus.js'),
  swift: () => require('highlight.js/lib/languages/swift.js'),
  tcl: () => require('highlight.js/lib/languages/tcl.js'),
  thrift: () => require('highlight.js/lib/languages/thrift.js'),
  typescript: () => require('highlight.js/lib/languages/typescript.js'),
  vala: () => require('highlight.js/lib/languages/vala.js'),
  vbnet: () => require('highlight.js/lib/languages/vbnet.js'),
  verilog: () => require('highlight.js/lib/languages/verilog.js'),
  vhdl: () => require('highlight.js/lib/languages/vhdl.js'),
  vim: () => require('highlight.js/lib/languages/vim.js'),
  x86asm: () => require('highlight.js/lib/languages/x86asm.js'),
  xml: () => require('highlight.js/lib/languages/xml.js'),
  yaml: () => require('highlight.js/lib/languages/yaml.js'),
};

function loadLanguage(language: string): boolean {
  if (known.has(language)) return !!engine?.getLanguage(language);
  // Fence labels are model output. Resolve only bundled or package language modules.
  if (!/^[a-z0-9_-]+$/.test(language)) return false;
  try {
    const loader = Object.hasOwn(bundledLanguages, language) ? bundledLanguages[language] : undefined;
    const grammar = loader ? loader() : require(`highlight.js/lib/languages/${language}.js`);
    engine ??= require('highlight.js/lib/core');
    engine!.registerLanguage(language, grammar as Parameters<typeof highlighter.registerLanguage>[1]);
    known.add(language);
    for (const child of embedded.get(language) ?? []) loadLanguage(child);
    return true;
  } catch {
    return false;
  }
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
