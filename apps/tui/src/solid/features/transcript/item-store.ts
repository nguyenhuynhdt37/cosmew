import {batch, createComputed, createMemo, createRoot, createSignal, onCleanup, untrack, type Accessor} from 'solid-js';
import {createStore, reconcile} from 'solid-js/store';
import {activityIds} from '../../../core/features/transcript/presentation';
import type {TranscriptItem} from '../../../core/features/transcript/logic';

/** The native list subscribes to ids; each row owns its immutable snapshot and text signal. */
export function createTranscriptItems(source: Accessor<readonly TranscriptItem[]>) {
  type Record = {
    read: Accessor<TranscriptItem>;
    active: Accessor<boolean>;
    activities: Accessor<string[]>;
    write: (item: TranscriptItem) => void;
    dispose: () => void;
    previous: TranscriptItem;
  };
  const [store, setStore] = createStore<{ids: string[]; byId: {[id: string]: Record}}>({
    ids: [],
    byId: Object.create(null),
  });
  const records = new Map<string, Record>();
  const make = (initial: TranscriptItem): Record =>
    createRoot(dispose => {
      const {content, ...rest} = initial;
      const [text, setText] = createSignal(content);
      const [metadata, setMetadata] = createSignal(rest);
      const read = createMemo(() => ({...metadata(), content: text()}));
      return {
        read,
        dispose,
        previous: initial,
        active: createMemo(() => !!(metadata().streaming || metadata().commandPending)),
        activities: createMemo(() => activityIds(read()), undefined, {
          equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
        }),
        write(item) {
          const {content, ...next} = item;
          const prior = untrack(metadata);
          if (
            Object.keys(prior).length !== Object.keys(next).length ||
            Object.keys(next).some(key => prior[key as keyof typeof prior] !== next[key as keyof typeof next])
          )
            setMetadata(next);
          setText(content);
          this.previous = item;
        },
      };
    });
  createComputed(() => {
    const items = source();
    untrack(() =>
      batch(() => {
        const ids = items.map(item => item.id);
        const retained = new Set(ids);
        for (const [id, record] of records)
          if (!retained.has(id)) {
            record.dispose();
            records.delete(id);
            setStore('byId', id, undefined!);
          }
        for (const item of items) {
          let record = records.get(item.id);
          if (!record) {
            record = make(item);
            records.set(item.id, record);
            setStore('byId', item.id, record);
          } else if (record.previous !== item) record.write(item);
        }
        setStore('ids', reconcile(ids));
      }),
    );
  });
  onCleanup(() => {
    for (const record of records.values()) record.dispose();
  });
  return {
    ids: () => store.ids,
    item: (id: string) => store.byId[id]?.read(),
    active: (id: string) => store.byId[id]?.active() ?? false,
    activities: (id: string) => store.byId[id]?.activities() ?? [],
  };
}
