import { useEffect, useState, type KeyboardEvent } from "react";
import { Search } from "lucide-react";
import { formatSize, searchModels, type HfModel } from "../../lib/llm";
import { Card } from "../../ui/Card";
import { cx } from "../../ui/cx";
import { inputClass } from "../../ui/Field";

const LIST_ID = "llm-model-results";

const details = (m: HfModel) =>
  `${m.task ? `${m.task} · ` : ""}${formatSize(m.sizeBytes)} · ${m.downloads.toLocaleString()} downloads${m.gated ? " · gated" : ""}`;

// A search box that suggests Hugging Face models as you type. Matches appear
// only while searching; picking one puts its name in the box.
export function ModelSearch({
  selected,
  onSelect,
}: {
  selected: string;
  onSelect: (model: HfModel) => void;
}) {
  // What's being typed, or null when the box just shows the selection.
  const [query, setQuery] = useState<string | null>(null);
  const [results, setResults] = useState<HfModel[] | null>(null);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const term = query?.trim() ?? "";
  const open = term !== "";

  // Waits for a pause in typing before asking Hugging Face.
  useEffect(() => {
    setResults(null);
    setError(null);
    setActive(0);
    if (!term) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      searchModels(term)
        .then((list) => {
          if (!cancelled) setResults(list);
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [term]);

  // Keeps the highlighted row in view while arrowing through the list.
  useEffect(() => {
    document.getElementById(`${LIST_ID}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function choose(model: HfModel) {
    onSelect(model);
    setQuery(null);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      setQuery(null);
    } else if (open && results?.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActive((i) => (i + step + results.length) % results.length);
      } else if (e.key === "Enter") {
        e.preventDefault();
        choose(results[active]);
      }
    }
  }

  return (
    <Card title="Model">
      <label className="relative flex items-center">
        <Search
          size={16}
          aria-hidden
          className="pointer-events-none absolute left-gutter-sm text-light-on-surface-variant"
        />
        <input
          type="text"
          role="combobox"
          aria-label="Search models"
          aria-expanded={open}
          aria-controls={LIST_ID}
          aria-activedescendant={open && results?.length ? `${LIST_ID}-${active}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Type to search Hugging Face models, e.g. qwen"
          className={cx(inputClass, "w-full pl-gutter-xl font-sans text-body-sm")}
          value={query ?? selected}
          onChange={(e) => setQuery(e.target.value)}
          // Typing over the shown selection starts a new search.
          onFocus={(e) => e.target.select()}
          onBlur={() => setQuery(null)}
          onKeyDown={onKeyDown}
        />
      </label>
      {open && (
        <ul
          id={LIST_ID}
          role="listbox"
          aria-label="Matching models"
          className="m-0 max-h-64 list-none divide-y divide-light-outline-variant overflow-y-auto rounded border border-light-outline-variant p-0"
        >
          {results?.map((m, i) => (
            <li
              key={m.id}
              id={`${LIST_ID}-${i}`}
              role="option"
              aria-selected={i === active}
              // mousedown, so the pick lands before the box loses focus.
              onMouseDown={(e) => {
                e.preventDefault();
                choose(m);
              }}
              onMouseEnter={() => setActive(i)}
              className={cx(
                "flex cursor-pointer items-center justify-between gap-gutter-md px-gutter-md py-gutter-xs",
                i === active && "bg-light-primary-container/50",
              )}
            >
              <span className="truncate font-mono text-mono-sm">{m.id}</span>
              <span className="shrink-0 text-label-sm text-light-on-surface-variant">
                {details(m)}
              </span>
            </li>
          ))}
          {!results?.length && (
            <li className="p-gutter-md text-body-sm text-light-on-surface-variant">
              {error ?? (results ? "No models match." : "Searching…")}
            </li>
          )}
        </ul>
      )}
      {!open && selected && (
        <p className="text-body-sm text-light-on-surface-variant">
          Selected: <span className="font-mono text-mono-sm">{selected}</span>
        </p>
      )}
    </Card>
  );
}
