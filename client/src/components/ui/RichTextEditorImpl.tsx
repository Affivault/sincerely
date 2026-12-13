import { useEditor, EditorContent, Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Bold,
  Italic,
  Underline as UnderlineIcon,
  Strikethrough,
  List,
  ListOrdered,
  Link as LinkIcon,
  Quote,
  Minus,
  Undo2,
  Redo2,
  FileText,
  ChevronDown,
  X,
} from 'lucide-react';
import type { RichTextEditorProps, Template } from './RichTextEditor.types';

/* ════════════════════════════════════════════════════════════════════════
   Everything that needs ProseMirror, and nothing that does not.

   The split is the point. This module and its dependencies are 366 kB -
   116 kB over the wire, and roughly a third of everything the browser had
   to parse before ANY screen appeared, including the login form. It got
   there honestly: AppLayout mounts the peek drawer, the drawer shows a
   contact's history, the history offers to write a reply, and a reply
   needs an editor. Five ordinary imports, and a stranger looking at the
   landing page was downloading a word processor.

   Nothing here is imported by name anywhere else. ../ui/RichTextEditor is
   the door, and it is the only door - see the note there about how this
   arrives before anybody asks for it.
   ════════════════════════════════════════════════════════════════════════ */

/* ─── Toolbar Button ──────────────────────────── */
function ToolbarBtn({
  active,
  onClick,
  title,
  children,
  disabled,
}: {
  active?: boolean;
  onClick: () => void;
  title: string;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onMouseDown={e => e.preventDefault()}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={active === undefined ? undefined : !!active}
      className={`p-1.5 rounded-md transition-colors ${
        active
          ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-sm'
          : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
      } disabled:opacity-30 disabled:pointer-events-none`}
    >
      {children}
    </button>
  );
}

/* ─── Toolbar Separator ───────────────────────── */
function Sep() {
  return <div className="w-px h-5 bg-[var(--border-subtle)] mx-0.5" />;
}

/* ─── Link Input Popover ──────────────────────── */
function LinkPopover({
  editor,
  onClose,
  up = false,
}: {
  editor: Editor;
  onClose: () => void;
  /** Open above the button: for a toolbar at the foot of a composer. */
  up?: boolean;
}) {
  const [url, setUrl] = useState(editor.getAttributes('link').href || '');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const setLink = () => {
    if (!url.trim()) {
      (editor.chain().focus().extendMarkRange('link') as any).unsetLink().run();
    } else {
      const href = url.startsWith('http') ? url : `https://${url}`;
      (editor.chain().focus().extendMarkRange('link') as any).setLink({ href }).run();
    }
    onClose();
  };

  return (
    <div className={`absolute ${up ? 'bottom-full mb-1' : 'top-full mt-1'} left-0 z-50 flex items-center gap-1.5 p-2 bg-[var(--bg-surface)] border border-[var(--border-default)] rounded-lg shadow-lg`}>
      <input
        ref={inputRef}
        value={url}
        onChange={e => setUrl(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') setLink();
          if (e.key === 'Escape') onClose();
        }}
        placeholder="https://example.com"
        aria-label="Link address"
        className="text-body bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded px-2 py-1.5 text-[var(--text-primary)] outline-none focus-visible:border-[var(--indigo)] focus-visible:shadow-[var(--ring-focus)] w-52"
      />
      <button
        onClick={setLink}
        className="px-2 py-1.5 rounded bg-[var(--text-primary)] text-[var(--bg-app)] text-body font-medium hover:opacity-90"
      >
        Apply
      </button>
      {editor.isActive('link') && (
        <button
          onClick={() => {
            (editor.chain().focus().extendMarkRange('link') as any).unsetLink().run();
            onClose();
          }}
          className="inline-flex min-h-6 min-w-6 items-center justify-center p-1.5 rounded hover:bg-[var(--bg-hover)]"
          title="Remove link"
          aria-label="Remove link"
        >
          <X className="h-3 w-3 text-[var(--text-tertiary)]" />
        </button>
      )}
    </div>
  );
}

/* ─── Template Picker ─────────────────────────── */
function TemplatePicker({
  templates,
  onSelect,
  onClose,
  up = false,
}: {
  templates: Template[];
  onSelect: (template: Template) => void;
  onClose: () => void;
  up?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose]);

  if (templates.length === 0) {
    return (
      <div
        ref={ref}
        className={`absolute ${up ? 'bottom-full mb-1 left-0' : 'top-full mt-1 right-0'} z-50 p-4 bg-[var(--bg-surface)] border border-[var(--border-default)] rounded-xl shadow-xl w-64`}
      >
        <p className="text-body text-[var(--text-tertiary)] text-center">
          No templates yet. Create one in the Templates page.
        </p>
      </div>
    );
  }

  return (
    <div
      ref={ref}
      className={`absolute ${up ? 'bottom-full mb-1 left-0' : 'top-full mt-1 right-0'} z-50 bg-[var(--bg-surface)] border border-[var(--border-default)] rounded-xl shadow-xl w-72 max-h-64 overflow-y-auto`}
    >
      <div className="px-3 py-2 border-b border-[var(--border-subtle)]">
        <p className="text-caption font-medium text-[var(--text-tertiary)]">
          Insert template
        </p>
      </div>
      {templates.map(t => (
        <button
          key={t.id}
          onClick={() => {
            onSelect(t);
            onClose();
          }}
          className="w-full text-left px-3 py-2.5 hover:bg-[var(--bg-hover)] transition-colors border-b border-[var(--border-subtle)] last:border-0"
        >
          <p className="text-strong font-medium text-[var(--text-primary)] truncate">{t.name}</p>
          <p className="text-caption text-[var(--text-tertiary)] truncate mt-0.5">{t.subject}</p>
        </button>
      ))}
    </div>
  );
}

/* ─── Main Editor ─────────────────────────────── */
/** The editor a Personalize insert goes to: whichever was last focused. */
let activeEditor: symbol | null = null;

export default function RichTextEditorImpl({
  initialContent = '',
  placeholder = 'Write your message...',
  label = 'Email body',
  onChange,
  onTemplateSelect,
  templates,
  minHeight = '200px',
  autoFocus = false,
  bare = false,
  toolbarSlot,
  contentClassName = 'px-4 py-3',
}: RichTextEditorProps) {
  const [showLink, setShowLink] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);

  const placedCaret = useRef(false);
  // With two editors on a page (a body and its A/B version), a tag from the
  // Personalize menu goes to the one last typed in, not both.
  const selfId = useRef(Symbol('editor'));
  useEffect(() => {
    if (!activeEditor) activeEditor = selfId.current;
    return () => { if (activeEditor === selfId.current) activeEditor = null; };
  }, []);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      Underline as any,
      Link.configure({
        openOnClick: false,
        HTMLAttributes: { class: 'text-blue-600 dark:text-blue-300 underline cursor-pointer' },
      }) as any,
      Placeholder.configure({ placeholder }),
    ],
    content: initialContent,
    autofocus: autoFocus,
    onUpdate: ({ editor: ed }) => {
      onChange?.(ed.getHTML(), ed.getText());
    },
    // Once somebody has clicked into the text, a tag goes where their caret
    // is; before that there is no caret worth honouring.
    onFocus: () => { placedCaret.current = true; activeEditor = selfId.current; },
    editorProps: {
      attributes: {
        class: `outline-none prose prose-sm max-w-none text-[var(--text-primary)] ${contentClassName}`,
        role: 'textbox',
        'aria-multiline': 'true',
        // The placeholder vanishes as soon as there is text, and says what to
        // do rather than what this is; the name has to be there either way.
        'aria-label': label,
        style: `min-height: ${minHeight}`,
      },
    },
  });

  // Sync external content changes (e.g. template insertion clears & sets)
  const setContent = useCallback(
    (html: string) => {
      if (!editor) return;
      editor.commands.setContent(html);
      onChange?.(editor.getHTML(), editor.getText());
    },
    [editor, onChange],
  );

  // Update content when initialContent changes from outside
  useEffect(() => {
    if (editor && initialContent && !editor.getText().trim()) {
      editor.commands.setContent(initialContent);
    }
  }, [editor, initialContent]);

  // Listen for AI reply insertion events
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.html && editor) {
        editor.commands.setContent(detail.html);
        onChange?.(editor.getHTML(), editor.getText());
      }
    };
    window.addEventListener('ai-reply-insert', handler);
    return () => window.removeEventListener('ai-reply-insert', handler);
  }, [editor, onChange]);

  // Insert text (e.g. personalization tokens) at the cursor
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (activeEditor && activeEditor !== selfId.current) return;
      if (detail?.text && editor) {
        // With no caret placed yet (the menu opened straight from a fresh
        // editor), the tag goes after what is written rather than before
        // "Hi". A signature at the end gets a line of its own.
        const atEnd = detail.atEnd || !placedCaret.current;
        const ownLine = atEnd && /^\{\{\s*signature\b/i.test(detail.text);
        editor.chain().focus(atEnd ? 'end' : undefined).insertContent(ownLine ? `<p>${detail.text}</p>` : detail.text).run();
        onChange?.(editor.getHTML(), editor.getText());
      }
    };
    window.addEventListener('rte-insert-text', handler);
    return () => window.removeEventListener('rte-insert-text', handler);
  }, [editor, onChange]);

  if (!editor) return null;

  const insertTemplate = (template: Template) => {
    setContent(template.body_html);
    onTemplateSelect?.(template);
  };

  /*
   * A composer can ask for the formatting buttons in its own action bar
   * (toolbarSlot), the way mail clients keep them by Send: a short set,
   * no strip of its own above the writing. Undo, redo, strike and rules
   * stay on their keys there.
   */
  if (toolbarSlot !== undefined) {
    const footTools = (
      <div className="flex items-center gap-0.5">
        <ToolbarBtn active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()} title="Bold (Ctrl+B)">
          <Bold className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()} title="Italic (Ctrl+I)">
          <Italic className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn active={editor.isActive('underline')} onClick={() => (editor.chain().focus() as any).toggleUnderline().run()} title="Underline (Ctrl+U)">
          <UnderlineIcon className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()} title="Bullet List">
          <List className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()} title="Numbered List">
          <ListOrdered className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <div className="relative">
          <ToolbarBtn active={editor.isActive('link') || showLink} onClick={() => setShowLink(!showLink)} title="Insert Link">
            <LinkIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
          {showLink && <LinkPopover up editor={editor} onClose={() => setShowLink(false)} />}
        </div>
        <ToolbarBtn active={editor.isActive('blockquote')} onClick={() => editor.chain().focus().toggleBlockquote().run()} title="Blockquote">
          <Quote className="h-3.5 w-3.5" />
        </ToolbarBtn>
        {templates && (
          <div className="relative">
            <ToolbarBtn active={showTemplates} onClick={() => setShowTemplates(!showTemplates)} title="Insert a template">
              <FileText className="h-3.5 w-3.5" />
            </ToolbarBtn>
            {showTemplates && (
              <TemplatePicker up templates={templates} onSelect={insertTemplate} onClose={() => setShowTemplates(false)} />
            )}
          </div>
        )}
      </div>
    );
    return (
      <>
        <EditorContent editor={editor} />
        {toolbarSlot && createPortal(footTools, toolbarSlot)}
      </>
    );
  }

  return (
    <div className={bare
      ? 'overflow-hidden'
      : 'border border-[var(--border-subtle)] rounded-lg bg-[var(--bg-surface)] overflow-hidden focus-within:border-[var(--text-primary)] transition-colors'}>
      {/* Toolbar */}
      <div className={`flex items-center gap-0.5 px-2 py-1.5 flex-wrap relative ${
        bare
          ? 'border-b border-[color:color-mix(in_srgb,var(--border-subtle)_60%,transparent)]'
          : 'border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]'
      }`}>
        <ToolbarBtn
          active={editor.isActive('bold')}
          onClick={() => editor.chain().focus().toggleBold().run()}
          title="Bold (Ctrl+B)"
        >
          <Bold className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          active={editor.isActive('italic')}
          onClick={() => editor.chain().focus().toggleItalic().run()}
          title="Italic (Ctrl+I)"
        >
          <Italic className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          active={editor.isActive('underline')}
          onClick={() => (editor.chain().focus() as any).toggleUnderline().run()}
          title="Underline (Ctrl+U)"
        >
          <UnderlineIcon className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          active={editor.isActive('strike')}
          onClick={() => editor.chain().focus().toggleStrike().run()}
          title="Strikethrough"
        >
          <Strikethrough className="h-3.5 w-3.5" />
        </ToolbarBtn>

        <Sep />

        <ToolbarBtn
          active={editor.isActive('bulletList')}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          title="Bullet List"
        >
          <List className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          active={editor.isActive('orderedList')}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          title="Numbered List"
        >
          <ListOrdered className="h-3.5 w-3.5" />
        </ToolbarBtn>

        <Sep />

        <div className="relative">
          <ToolbarBtn
            active={editor.isActive('link') || showLink}
            onClick={() => setShowLink(!showLink)}
            title="Insert Link"
          >
            <LinkIcon className="h-3.5 w-3.5" />
          </ToolbarBtn>
          {showLink && (
            <LinkPopover editor={editor} onClose={() => setShowLink(false)} />
          )}
        </div>
        <ToolbarBtn
          active={editor.isActive('blockquote')}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          title="Blockquote"
        >
          <Quote className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
          title="Horizontal Rule"
        >
          <Minus className="h-3.5 w-3.5" />
        </ToolbarBtn>

        <Sep />

        <ToolbarBtn
          onClick={() => editor.chain().focus().undo().run()}
          disabled={!editor.can().undo()}
          title="Undo"
        >
          <Undo2 className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          onClick={() => editor.chain().focus().redo().run()}
          disabled={!editor.can().redo()}
          title="Redo"
        >
          <Redo2 className="h-3.5 w-3.5" />
        </ToolbarBtn>

        {/* Template picker */}
        {templates && (
          <>
            <div className="flex-1" />
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowTemplates(!showTemplates)}
                aria-expanded={showTemplates}
                className={`flex items-center gap-1 px-2 py-1 rounded-md text-caption font-medium transition-colors ${
                  showTemplates
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm'
                    : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <FileText className="h-3 w-3" />
                Templates
                <ChevronDown className="h-2.5 w-2.5" />
              </button>
              {showTemplates && (
                <TemplatePicker
                  templates={templates}
                  onSelect={insertTemplate}
                  onClose={() => setShowTemplates(false)}
                />
              )}
            </div>
          </>
        )}
      </div>

      {/* Editor area */}
      <EditorContent editor={editor} />
    </div>
  );
}
