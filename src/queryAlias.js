/**
 * v1.17.16 — context association via the EXISTING alias dictionary only.
 *
 *   { "红盾": "Hard Lessons", "示例": "example" }
 *
 * Nothing about this is stored in n-gram weights, tags, or the graph. We simply
 * look for dictionary keys in the query text and append their canonical terms to
 * the query string (normal lexical recall then does the rest). One pass, no chaining.
 */

export function expandWithAliasDictionary(text, aliases = null) {
  const source = String(text ?? '');
  if (!source.trim()) return { applied: false, text: source, added: [] };
  let entries = [];
  if (aliases instanceof Map) entries = [...aliases.entries()];
  else if (aliases && typeof aliases === 'object') entries = Object.entries(aliases);
  if (entries.length === 0) return { applied: false, text: source, added: [] };

  const lower = source.toLowerCase();
  let out = source;
  const added = [];
  for (const [rawAlias, rawCanonical] of entries) {
    const alias = String(rawAlias ?? '').trim();
    const canonical = String(rawCanonical ?? '').trim();
    if (!alias || !canonical || alias.toLowerCase() === canonical.toLowerCase()) continue;
    if (!lower.includes(alias.toLowerCase())) continue;
    if (out.toLowerCase().includes(canonical.toLowerCase())) continue;
    out = `${out} ${canonical}`;
    added.push({ alias, canonical });
  }
  return { applied: added.length > 0, text: out, added };
}
