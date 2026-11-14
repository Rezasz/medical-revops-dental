import { Search } from 'lucide-react';

/** The help search (plan FD-82). It only holds the text: the page filters the bundled articles in the browser, and the
 * text never leaves it. */
export function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="help-search">
      <span className="sr-only">Search help</span>
      <Search size={16} aria-hidden />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={'Search the guides — e.g. "after-hours", "macro", "recall text"'}
        autoComplete="off"
        spellCheck={false}
        maxLength={200}
      />
    </label>
  );
}
