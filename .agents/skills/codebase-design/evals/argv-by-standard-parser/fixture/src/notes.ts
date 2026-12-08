export type Note = { title: string; body: string };

export const NOTES: Note[] = [
  { title: "Buy milk", body: "Two litres, oat milk." },
  { title: "Milk the deadline", body: "Ask for one more week." },
  { title: "Use -h for help", body: "Every command prints its options." },
  { title: "Plan trip", body: "Book the train." },
];

// Titles of the notes whose title or body contains the text, ignoring case.
export function findNotes(text: string, limit = Infinity, notes: Note[] = NOTES): string[] {
  const needle = text.toLowerCase();
  return notes
    .filter((note) => `${note.title}\n${note.body}`.toLowerCase().includes(needle))
    .slice(0, limit)
    .map((note) => note.title);
}
