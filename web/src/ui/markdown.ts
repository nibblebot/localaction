// Notes render as Markdown with raw HTML off; markdown-it's link validation already drops
// `javascript:`, `vbscript:`, `file:`, and non-image `data:` URLs. Links open in a new tab without
// handing the app window to the target.
import MarkdownIt from 'markdown-it';

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });

const defaultLinkOpen =
  md.renderer.rules.link_open ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx]!;
  token.attrSet('target', '_blank');
  token.attrSet('rel', 'noopener noreferrer nofollow');
  return defaultLinkOpen(tokens, idx, options, env, self);
};

/** HTML for a note body; safe to set as `innerHTML`. */
export function renderMarkdown(body: string): string {
  return md.render(body);
}
