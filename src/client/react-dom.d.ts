/**
 * Minimal ambient types for the platform-provided `react-dom`.
 *
 * The shell seeds `react-dom` into the frozen module table the client bundle
 * requires from (see `PLATFORM_MODULES` in `build.mjs`), so the floating recall
 * layer can portal to `document.body` without bundling a second React DOM. The
 * repository does not install `@types/react-dom` — only `react-dom` itself is a
 * devDependency, for the server-rendered component tests — and adding a package
 * is not something a plugin release should need for one import. This file
 * declares exactly the one export the plugin uses, so the type check stays
 * honest about the call shape without pretending to type the whole module.
 *
 * Keep it a script (no top-level import/export): that is what makes the
 * `declare module` an ambient declaration for the bare specifier.
 */
declare module 'react-dom' {
  import type { ReactElement, ReactNode } from 'react'

  /**
   * Render a React node into a different DOM container.
   *
   * @param children - the node to portal.
   * @param container - the DOM node to render into.
   * @param key - optional identity of the portal.
   * @returns the portal element to place in a React tree.
   */
  export function createPortal(
    children: ReactNode,
    container: Element | DocumentFragment,
    key?: string | number | null,
  ): ReactElement
}
