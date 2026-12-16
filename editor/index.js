import { addRowAfter, goToNextCell, isInTable } from '@tiptap/pm/tables'
import { uploads, UploadPanel } from './uploads.js'
import { FilePanelController, FormattingToolbarController } from '@blocknote/react'
import { offset, flip, shift } from '@floating-ui/dom'
import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { MantineProvider } from '@mantine/core'
import { BlockNoteEditor, BlockNoteSchema, defaultBlockSpecs } from '@blocknote/core'
import { zh } from '@blocknote/core/locales'
import { BlockNoteView } from '@blocknote/mantine'
import '@blocknote/mantine/style.css'
export { template, compareDocs } from './templates.js'

const { video, audio, ...blockSpecs } = defaultBlockSpecs
const schema = BlockNoteSchema.create({ blockSpecs })
const nonce = document.querySelector('script[nonce]')?.nonce
const options = {
  schema,
  dictionary: zh,
  tables: { headers: true, splitCells: true, cellBackgroundColor: true, cellTextColor: true },
  links: {
    isValidLink(href) {
      const u = URL.parse(href)
      return !!u && ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password
    },
    HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer' },
  },
  domAttributes: {
    editor: { 'aria-label': '文档正文', role: 'textbox', 'aria-multiline': 'true', spellcheck: 'false' },
  },
  _tiptapOptions: {
    injectNonce: nonce,
    editorProps: {
      handleKeyDown(view, event) {
        if (event.key !== 'Tab' || event.shiftKey || event.isComposing || !isInTable(view.state)) return false
        if (goToNextCell(1)(view.state)) return false
        if (!addRowAfter(view.state, view.dispatch)) return false
        goToNextCell(1)(view.state, view.dispatch)
        return true
      },
    },
  },
}
const displayProps = new Set(['color', 'background-color', 'text-align', 'width'])
export function applyReadStyles(root) {
  for (const el of root.querySelectorAll('.prose [data-view-style]')) {
    for (const decl of el.dataset.viewStyle.split(';')) {
      const [key, v] = decl.trim().split(':')
      if (displayProps.has(key) && v) el.style.setProperty(key, v.trim())
    }
    delete el.dataset.viewStyle
  }
}
let serializer
export function renderDoc(blocks) {
  serializer ??= BlockNoteEditor.create(options)
  const root = document.createElement('div')
  root.className = 'prose'
  // Move serializer-provided styles out of markup before parsing. The document
  // policy permits individual DOM style properties only. Never parse user HTML.
  root.innerHTML = serializer
    .blocksToHTMLLossy(blocks)
    .replace(/<[^>]+>/g, (tag) => tag.replace(' style="', ' data-view-style="'))
  for (const p of root.querySelectorAll('p')) if (p.textContent === '\ufffc') p.replaceChildren()
  for (const table of root.querySelectorAll('table')) {
    const wrap = document.createElement('div')
    wrap.className = 'tableWrapper'
    table.replaceWith(wrap)
    wrap.append(table)
  }
  for (const input of root.querySelectorAll('input')) input.disabled = true
  for (const image of root.querySelectorAll('img')) {
    const link = document.createElement('a')
    link.className = 'document-image'
    link.href = image.src
    link.title = '查看原图'
    image.replaceWith(link)
    link.append(image)
  }
  for (const link of root.querySelectorAll('a')) {
    if (
      !link.classList.contains('document-image') &&
      link.origin === location.origin &&
      /^\/vibe\/api\/systems\/\d+\/files\//.test(link.pathname)
    ) {
      link.className = 'document-file'
      link.download = ''
      link.href = link.pathname + '?download=1'
      continue
    }
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
  }
  return root.outerHTML
}

export function mountEditor(host, blocks, onChange, storage) {
  const files = uploads(host, storage)
  const editor = BlockNoteEditor.create({ ...options, initialContent: blocks, uploadFile: files.uploadFile })
  files.connect(editor)
  const root = createRoot(host)
  const dialog = host.closest('dialog')
  const floating = document.createElement('div')
  floating.className = 'bn-floating'
  dialog.append(floating)
  root.render(
    h(
      MantineProvider,
      {
        withCssVariables: false,
        withGlobalClasses: false,
        getRootElement: () => undefined,
        getStyleNonce: () => nonce,
      },
      h(
        BlockNoteView,
        {
          editor,
          theme: 'light',
          onChange,
          portalElements: { default: floating },
          formattingToolbar: false,
          filePanel: false,
        },
        h(FilePanelController, { filePanel: UploadPanel }),
        h(FormattingToolbarController, {
          floatingUIOptions: {
            useFloatingOptions: {
              middleware: [offset(24), flip({ boundary: dialog }), shift({ boundary: dialog, padding: 12 })],
            },
          },
        }),
      ),
    ),
  )
  return {
    read: () => ({ type: 'blocknote', version: 1, blocks: files.read(editor.document) }),
    applyUpdates(updates) {
      editor.transact(() => {
        for (const { id, content } of updates) editor.updateBlock(id, { content })
      })
    },
    focus() {
      editor.setTextCursorPosition(
        editor.document.find((b) => b.type === 'paragraph') || editor.document[0],
        'start',
      )
      editor.focus()
    },
    destroy() {
      files.destroy()
      root.unmount()
      floating.remove()
    },
  }
}
