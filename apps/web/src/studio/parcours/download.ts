/** Copie dans le presse-papiers ; si c'est impossible (refus, contexte non securise), telechargement du texte en fichier. */
export async function copyOrDownload(text: string, filename: string, onResult: (copied: boolean) => void): Promise<void> {
  try {
    if (!navigator.clipboard) throw new Error('clipboard');
    await navigator.clipboard.writeText(text);
    onResult(true);
  } catch {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    onResult(false);
  }
}
