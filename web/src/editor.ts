import { basicSetup } from 'codemirror';
import { EditorState, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { stex } from '@codemirror/legacy-modes/mode/stex';

export interface LatexEditorOptions {
  parent: HTMLElement;
  onChange: (content: string) => void;
  onSave: () => void;
}

const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: 'var(--code-size)',
    backgroundColor: 'var(--paper)',
    color: 'var(--ink)',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
    lineHeight: 'var(--code-leading)',
    overflow: 'auto',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--paper)',
    color: 'var(--quiet)',
    borderRight: '0',
  },
  '.cm-content': {
    paddingBlock: 'var(--code-top) 12px',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 12px 0 0',
    minWidth: 'var(--gutter-width)',
  },
  '.cm-foldGutter': { position: 'absolute', right: 0, top: 0 },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-content:focus-visible': { outline: '3px solid var(--ink)', outlineOffset: '-3px' },
  '&.cm-focused .cm-cursor': {
    borderLeftColor: 'var(--accent-text)',
  },
  '&.cm-focused .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--line)',
  },
});

const latexHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.tagName, tags.function(tags.variableName)], color: 'var(--accent-text)' },
  { tag: tags.atom, color: 'var(--ink)' },
  { tag: tags.comment, color: 'var(--quiet)' },
]);

export class LatexEditor {
  private view: EditorView;
  private readonly extensions: Extension[];

  constructor(opts: LatexEditorOptions) {
    const saveKeymap = Prec.highest(
      keymap.of([
        {
          key: 'Mod-s',
          run: () => {
            opts.onSave();
            return true;
          },
        },
      ]),
    );

    this.extensions = [
      basicSetup,
      StreamLanguage.define(stex),
      EditorView.lineWrapping,
      syntaxHighlighting(latexHighlight),
      editorTheme,
      saveKeymap,
      EditorView.updateListener.of((update) => {
        if (update.docChanged) opts.onChange(update.state.doc.toString());
      }),
    ];

    this.view = new EditorView({
      state: EditorState.create({ extensions: this.extensions }),
      parent: opts.parent,
    });
  }

  getContent(): string {
    return this.view.state.doc.toString();
  }

  setContent(text: string): void {
    this.view.setState(EditorState.create({ doc: text, extensions: this.extensions }));
    // The scroller keeps the position of the previous document otherwise.
    this.view.scrollDOM.scrollTop = 0;
  }

  jumpToLine(line: number): void {
    const clamped = Math.max(1, Math.min(line, this.view.state.doc.lines));
    const lineInfo = this.view.state.doc.line(clamped);
    this.view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: 'center' }),
    });
    this.view.focus();
  }

  focus(): void {
    this.view.focus();
  }

  destroy(): void {
    this.view.destroy();
  }
}
