import type { Song } from "./api";
import { Field, TagsField } from "./fields";
import { sectionColor } from "./sections";
import { playOrder } from "./slides";

export default function DetailsPane({ song, onChange }: { song: Song; onChange: (p: Partial<Song>) => void }) {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3.5">
      <Field label="Author(s)" value={song.author} onChange={(v) => onChange({ author: v })} />
      <Field label="Copyright" value={song.copyright} onChange={(v) => onChange({ copyright: v })} />
      <div className="grid grid-cols-3 gap-2.5">
        <Field label="CCLI #" value={song.ccli_number} onChange={(v) => onChange({ ccli_number: v })} />
        <Field label="Key" value={song.key} onChange={(v) => onChange({ key: v })} />
        <Field label="Tempo (BPM)" value={song.tempo} onChange={(v) => onChange({ tempo: v })} />
      </div>
      <TagsField tags={song.tags} onChange={(tags) => onChange({ tags })} />
      <Field label="Notes" value={song.notes} onChange={(v) => onChange({ notes: v })} multiline />
    </div>
  );
}

export function PlayOrderPane({ song, onChange }: { song: Song; onChange: (p: Partial<Song>) => void }) {
  const sections = song.sections;
  const effective = song.arrangement.length > 0 ? song.arrangement : sections.map((s) => s.key);
  const labelOf = (key: string) => sections.find((s) => s.key === key)?.label ?? key;

  function setArrangement(next: string[]) {
    const isDefault = next.length === sections.length && next.every((k, i) => k === sections[i].key);
    onChange({ arrangement: isDefault ? [] : next });
  }

  if (sections.length === 0) {
    return (
      <div className="flex-1 min-h-0 p-4 flex items-center justify-center text-center">
        <p className="text-[12.5px] font-body-ui text-on-surface-variant">
          Add lyric sections first to customize their play order.
        </p>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[12px] font-body-ui text-on-surface-variant leading-snug">
          Click sections below to repeat or reorder them (e.g. Verse 1 → Chorus → Verse 2 → Chorus).
        </p>
        {song.arrangement.length > 0 && (
          <button
            type="button"
            onClick={() => onChange({ arrangement: [] })}
            className="text-[12px] font-body-ui font-medium text-primary hover:underline shrink-0"
          >
            Reset
          </button>
        )}
      </div>

      <div className="space-y-1.5">
        <span className="field-label !mb-0">Current order</span>
        <ol className="flex flex-wrap gap-1.5 pt-1">
          {playOrder(song).map((s, i) => {
            const label = labelOf(s.key);
            const color = sectionColor(label);
            return (
              <li
                key={`${s.key}-${i}`}
                className="motion-item ctl-active rounded-lg pl-2 pr-1 py-1 text-[12px] font-body-ui font-medium flex items-center gap-1.5"
              >
                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: color }} />
                <span>{i + 1}. {label}</span>
                <button
                  type="button"
                  aria-label={`Remove ${label} from play order`}
                  onClick={() => setArrangement(effective.filter((_, j) => j !== i))}
                  className="p-0.5 rounded opacity-65 hover:opacity-100 hover:text-error"
                >
                  <span className="material-symbols-outlined !text-[14px]">close</span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      <div className="space-y-1.5 pt-1 border-t border-outline-variant/60">
        <span className="field-label !mb-0 pt-2">Append section</span>
        <div className="flex flex-wrap gap-1.5 pt-1">
          {sections.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => setArrangement([...effective, s.key])}
              className="ctl rounded-lg px-2.5 py-1 text-[12px] font-body-ui font-medium text-on-surface flex items-center gap-1.5"
            >
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: sectionColor(s.label) }} />
              <span>+ {s.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
