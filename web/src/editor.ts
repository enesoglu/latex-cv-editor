import { basicSetup } from 'codemirror';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { StreamLanguage } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';

export interface LatexEditorOptions {
  parent: HTMLElement;
  onChange: (content: string) => void;
  onSave: () => void;
}

const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '13.5px',
    backgroundColor: '#1e1f22',
    color: '#dfe1e5',
  },
  '.cm-scroller': {
    fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
    lineHeight: '1.5',
    overflow: 'auto',
  },
  '.cm-gutters': {
    backgroundColor: '#191a1d',
    color: '#6e7681',
    borderRight: '1px solid #2b2d30',
  },
  '.cm-activeLine': {
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    color: '#c9d1d9',
  },
  '&.cm-focused .cm-cursor': {
    borderLeftColor: '#79c0ff',
  },
  '&.cm-focused .cm-selectionBackground, ::selection': {
    backgroundColor: 'rgba(56, 139, 253, 0.3)',
  },
});

export class LatexEditor {
  private view: EditorView;
  private readOnlyCompartment = new Compartment();
  private suppressChange = false;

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

    const state = EditorState.create({
      doc: '',
      extensions: [
        basicSetup,
        StreamLanguage.define(stex),
        EditorView.lineWrapping,
        editorTheme,
        saveKeymap,
        this.readOnlyCompartment.of(EditorState.readOnly.of(false)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !this.suppressChange) {
            opts.onChange(update.state.doc.toString());
          }
        }),
      ],
    });

    this.view = new EditorView({
      state,
      parent: opts.parent,
    });
  }

  getContent(): string {
    return this.view.state.doc.toString();
  }

  setContent(text: string): void {
    this.suppressChange = true;
    try {
      this.view.dispatch({
        changes: {
          from: 0,
          to: this.view.state.doc.length,
          insert: text,
        },
      });
    } finally {
      this.suppressChange = false;
    }
  }

  setReadOnly(readOnly: boolean): void {
    this.view.dispatch({
      effects: this.readOnlyCompartment.reconfigure(EditorState.readOnly.of(readOnly)),
    });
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
