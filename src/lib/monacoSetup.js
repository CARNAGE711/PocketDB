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
