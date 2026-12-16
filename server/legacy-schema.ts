import { getSchema, Mark } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { TaskList, TaskItem } from '@tiptap/extension-list'
import { Highlight } from '@tiptap/extension-highlight'

export function safeUrl(href: unknown) {
  if (typeof href !== 'string' || href.length > 2048) return false
  const url = URL.parse(href)
  return !!url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
}
const link = Mark.create({
  name: 'link',
  inclusive: false,
  addAttributes: () => ({ href: { default: null } }),
  parseHTML: () => [{ tag: 'a[href]', getAttrs: (el) => (safeUrl(el.getAttribute('href')) ? {} : false) }],
  renderHTML: ({ mark }) => [
    'a',
    { href: safeUrl(mark.attrs.href) ? mark.attrs.href : null, rel: 'noopener noreferrer', target: '_blank' },
    0,
  ],
})
// Both the editor and read-only documents use CSS for table layout, including pasted tables.
export const extensions = [
  StarterKit.configure({ link: false, heading: { levels: [2, 3] }, trailingNode: false }),
  link,
  Highlight,
  TaskList,
  TaskItem.configure({ nested: true }),
  Table.extend({ renderHTML: () => ['div', { class: 'tableWrapper' }, ['table', ['tbody', 0]]] }),
  TableRow,
  TableCell,
  TableHeader,
]
export const schema = getSchema(extensions)
