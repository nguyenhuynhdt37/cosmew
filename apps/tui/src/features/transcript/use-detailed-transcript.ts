import {createSignal} from 'solid-js';

export function useDetailedTranscript(initial = false) {
  const [detailed, setDetailed] = createSignal(initial);
  return {
    get detailed() {
      return detailed();
    },
    setDetailed,
    toggleDetailed: () => setDetailed(value => !value),
  };
}
