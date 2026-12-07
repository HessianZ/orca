import { formatFileLinkLocation } from '../../../../../src/shared/file-links/file-link-location'
import { botItemReferenceNumber } from '../../../../../src/shared/bots/bot-item-references'
import { routeNativeChatHref } from '../../../../../src/shared/native-chat/file-access/native-chat-href-routing'

export type MarkdownHrefRoute =
  | { kind: 'web'; url: string }
  | { kind: 'file'; pathText: string }
  | { kind: 'item'; number: number }
  | { kind: 'none' }

export function routeMarkdownHref(href: string): MarkdownHrefRoute {
  const number = botItemReferenceNumber(href)
  if (number !== null) {
    return { kind: 'item', number }
  }
  const route = routeNativeChatHref(href)
  if (route.kind !== 'file') {
    return route
  }
  return { kind: 'file', pathText: formatFileLinkLocation(route) }
}
