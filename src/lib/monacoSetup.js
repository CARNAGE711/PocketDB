/**
 * Monaco Editor offline setup.
 *
 * @monaco-editor/react loads Monaco from a CDN by default; we instead pass
 * it a locally-bundled `monaco-editor` instance + workers so the studio is
 * fully offline (a core PocketDB requirement).
 */
import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { loader } from '@monaco-editor/react';

self.MonacoEnvironment = {
  getWorker(_workerId, label) {
    // JSON and JS/TS get their language workers; everything else uses the
    // generic editor worker. All workers are bundled locally (no CDN).
    if (label === 'json') return new JsonWorker();
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    return new EditorWorker();
  },
};

loader.config({ monaco });

/* Monaco occasionally rejects an internal cancellation after its owner has
 * already been disposed (e.g. the word-highlighter delayer during editor
 * teardown). Chromium surfaces that rejected promise as an uncaught error even
 * though it is expected. Suppress only Monaco's CancellationError — name and
 * message are both "Canceled" — and let every real error through. */
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  if (reason instanceof Error && reason.name === 'Canceled' && reason.message === 'Canceled') {
    event.preventDefault();
  }
});

/* Web Studio theme: seamless with the #0c1119 editor pane. */
monaco.editor.defineTheme('pocketdb-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: '', foreground: 'cbd5e1', background: '0c1119' },
    { token: 'comment', foreground: '5b6b7f', fontStyle: 'italic' },
    { token: 'keyword', foreground: '7dd3fc' },
    { token: 'string', foreground: 'a7f3d0' },
    { token: 'number', foreground: 'fcd34d' },
    { token: 'tag', foreground: '6ee7b7' },
    { token: 'attribute.name', foreground: '93c5fd' },
    { token: 'delimiter', foreground: '7c8ba1' },
    { token: 'type', foreground: '67e8f9' },
    { token: 'function', foreground: 'e2e8f0' },
  ],
  colors: {
    'editor.background': '#0c1119',
    'editor.foreground': '#cbd5e1',
    'editorGutter.background': '#0c1119',
    'editorLineNumber.foreground': '#334155',
    'editorLineNumber.activeForeground': '#94a3b8',
    'editor.lineHighlightBackground': '#ffffff08',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#10b9812e',
    'editor.inactiveSelectionBackground': '#10b98118',
    'editor.selectionHighlightBackground': '#10b98114',
    'editorCursor.foreground': '#10b981',
    'editorIndentGuide.background1': '#ffffff0a',
    'editorIndentGuide.activeBackground1': '#ffffff1a',
    'editorWhitespace.foreground': '#ffffff0d',
    'editorWidget.background': '#101722',
    'editorWidget.border': '#ffffff12',
    'editorSuggestWidget.background': '#101722',
    'editorSuggestWidget.border': '#ffffff12',
    'editorSuggestWidget.selectedBackground': '#ffffff0a',
    'editorHoverWidget.background': '#101722',
    'editorHoverWidget.border': '#ffffff12',
    'minimap.background': '#0c1119',
    'scrollbarSlider.background': '#ffffff12',
    'scrollbarSlider.hoverBackground': '#ffffff20',
    'scrollbarSlider.activeBackground': '#ffffff2b',
    'editorOverviewRuler.border': '#00000000',
    'editorError.foreground': '#fb7185',
    'editorWarning.foreground': '#fbbf24',
  },
});

/* Syntax diagnostics only — the virtual project has no node_modules types,
   so semantic validation would only add noise. */
for (const defaults of [monaco.languages.typescript.typescriptDefaults, monaco.languages.typescript.javascriptDefaults]) {
  defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
  defaults.setCompilerOptions({
    target: monaco.languages.typescript.ScriptTarget.ES2020,
    module: monaco.languages.typescript.ModuleKind.ESNext,
    moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
    jsx: monaco.languages.typescript.JsxEmit.ReactJSX,
    allowJs: true,
    allowNonTsExtensions: true,
    noEmit: true,
  });
}
