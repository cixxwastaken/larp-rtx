// Builds hub markup from nodes. Names, messages and hardware strings come from
// other players, so they only ever reach the page as text nodes.

export type Child = Node | string | null | undefined | false

export type Props = {
  class?: string
  id?: string
  type?: string
  attrs?: Record<string, string>
  data?: Record<string, string>
  disabled?: boolean
  hidden?: boolean
}

export function h(tag: string, props: Props = {}, ...children: Child[]): HTMLElement {
  const node = document.createElement(tag)
  if (props.class) node.className = props.class
  if (props.id) node.id = props.id
  if (props.type) node.setAttribute('type', props.type)
  for (const [name, value] of Object.entries(props.attrs ?? {})) node.setAttribute(name, value)
  for (const [name, value] of Object.entries(props.data ?? {})) node.dataset[name] = value
  if (props.disabled) (node as HTMLButtonElement).disabled = true
  if (props.hidden) node.hidden = true
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue
    node.append(typeof child === 'string' ? document.createTextNode(child) : child)
  }
  return node
}

export function button(label: string, data: Record<string, string>, extra: Props = {}): HTMLElement {
  return h('button', { type: 'button', class: 'btn sm', ...extra, data }, label)
}

/** Replaces a host's children, skipping the empty ones. */
export function fill(host: HTMLElement, ...children: Child[]): void {
  host.replaceChildren(...children.filter((child): child is Node | string => child !== null && child !== undefined && child !== false))
}
