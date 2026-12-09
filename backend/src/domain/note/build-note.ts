/**
 * domain/note/build-note.ts
 *
 * Costruisce la nota finale per la timbratura OrangeHRM.
 * Concatena la nota utente e la nota automatica, troncando a MAX_NOTE caratteri.
 */

const MAX_NOTE = 250;

/**
 * Costruisce la nota finale combinando nota utente e nota automatica.
 *
 * @param userNote  - Nota inserita dall'utente (può essere undefined o vuota)
 * @param autoNote  - Nota generata automaticamente dal sistema
 * @param separator - Separatore tra le due note (default: ' — ')
 * @returns Stringa finale, al massimo MAX_NOTE caratteri
 */
export function buildNote(
  userNote: string | undefined,
  autoNote: string,
  separator = ' — ',
): string {
  const user = userNote?.trim() ?? '';
  const auto = autoNote.trim();

  let note: string;

  if (!user && !auto) {
    return '';
  } else if (!user) {
    note = auto;
  } else if (!auto) {
    note = user;
  } else {
    note = `${user}${separator}${auto}`;
  }

  // Tronca a MAX_NOTE caratteri
  if (note.length > MAX_NOTE) {
    return note.slice(0, MAX_NOTE);
  }

  return note;
}
