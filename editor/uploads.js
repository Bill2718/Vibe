import { createElement as h, useState } from 'react'
import { UploadTab } from '@blocknote/react'

// Only offer uploads to this workspace. A remote embed could be unavailable
// when the document is read later and would bypass system membership checks.
export function UploadPanel({ blockId }) {
  const [busy, setLoading] = useState(false)
  return h(
    'div',
    { className: 'bn-panel local-upload', 'aria-busy': busy },
    h(UploadTab, { blockId, setLoading }),
    h('small', null, busy ? '正在上传…' : '选择本地文件，单个不超过 100 MB'),
  )
}

export function uploads(host, { send, discard }) {
  const form = host.closest('form')
  const picker = form.querySelector('.pick-files')
  const button = form.querySelector('.add-files')
  const error = form.querySelector('.error')
  const ids = []
  let pending = 0,
    closed = false

  function refresh() {
    if (closed) return
    button.textContent = pending ? '上传中…' : '图片与附件'
    for (const control of form.querySelectorAll('footer :is([type=submit],[data-action=preview],.add-files)'))
      control.disabled = !!pending
  }
  async function uploadFile(file) {
    pending++
    refresh()
    error.textContent = ''
    try {
      if (!file.size) throw Error('不能上传空文件')
      if (file.size > 100 * 1024 * 1024) throw Error('单个文件不能超过 100 MB')
      const result = await send(file)
      if (closed) {
        discard([result.id])
        throw Error('已取消编辑')
      }
      ids.push(result.id)
      return { type: result.type, props: { name: result.name, url: result.url } }
    } catch (err) {
      if (!closed) error.textContent = err.message
      throw err
    } finally {
      pending--
      refresh()
    }
  }
  function connect(editor) {
    async function insert(files) {
      let anchor = editor.getTextCursorPosition().block
      const errors = []
      for (const file of files) {
        if (closed) return
        try {
          const block = await uploadFile(file)
          if (closed) return
          const target = editor.getBlock(anchor.id) || editor.getTextCursorPosition().block
          anchor =
            target.type === 'paragraph' && !target.content.length && !target.children.length
              ? editor.updateBlock(target, block)
              : editor.insertBlocks([block], target, 'after')[0]
        } catch (err) {
          errors.push(err.message)
        }
      }
      if (closed) return
      if (errors.length) error.textContent = errors[0]
      if (anchor.type === 'file' || anchor.type === 'image') {
        const next = editor.getNextBlock(anchor)
        const cursor =
          next?.type === 'paragraph' && !next.content.length
            ? next
            : editor.insertBlocks([{ type: 'paragraph' }], anchor, 'after')[0]
        editor.setTextCursorPosition(cursor, 'start')
        editor.focus()
      }
    }
    // Screenshots may also contain HTML or plain text. Take the binary data
    // first, leaving text-only paste and internal block copies to BlockNote.
    host.addEventListener(
      'paste',
      (event) => {
        const data = event.clipboardData
        if (
          !data?.files.length ||
          !event.target.closest('.bn-editor') ||
          data.types.includes('blocknote/html')
        )
          return
        event.preventDefault()
        event.stopPropagation()
        void insert([...data.files])
      },
      true,
    )
    button.onclick = () => picker.click()
    picker.onchange = () => {
      const files = [...picker.files]
      picker.value = ''
      if (files.length) void insert(files)
    }
  }
  return {
    uploadFile,
    connect,
    read(blocks) {
      if (pending) throw Error('请等待上传完成')
      for (const block of blocks) {
        if (
          ['file', 'image'].includes(block.type) &&
          !/^\/vibe\/api\/systems\/\d+\/files\/[a-f0-9-]{36}$/.test(block.props.url)
        )
          throw Error('请上传图片或附件，或删除空文件块')
        if (block.children?.length) this.read(block.children)
      }
      return blocks
    },
    destroy() {
      closed = true
      if (ids.length) discard(ids)
    },
  }
}
