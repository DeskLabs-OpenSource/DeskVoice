/**
 * A frase que leva o vocabulário do agente à instrução do modelo de voz, num lugar só, usada pelos
 * dois motores. Nenhum dos dois provedores tem campo de vocabulário para o modelo que conversa; o
 * campo de cada um vale só para a transcrição lateral (ver o cabeçalho de cada motor).
 *
 * Fica em inglês, como o "Speak only in …" que vem logo depois dela.
 */

/** Sem termos, devolve as instruções intactas: a mensagem ao provedor fica byte a byte a de antes. */
export function instructionsWithVocabulary(instructions: string, vocabulary: readonly string[] | undefined): string {
  if (!vocabulary || vocabulary.length === 0) return instructions;
  return `${instructions}\n\nNames and terms that may come up in this call, spelled as written: ${vocabulary.join("; ")}.`;
}

/**
 * O `prompt` da transcrição da OpenAI, em texto livre, como a referência pede para a família
 * `gpt-4o-transcribe`: o mesmo nos dois motores que transcrevem com ela (a transcrição lateral do OpenAI
 * Realtime e o transcritor do pipeline). Sem termos, `undefined`: o campo nem vai, e a sessão fica igual à
 * de antes.
 */
export function transcriptionPromptOf(vocabulary: readonly string[] | undefined): string | undefined {
  if (!vocabulary || vocabulary.length === 0) return undefined;
  return `Names and terms that may appear: ${vocabulary.join(", ")}.`;
}

/** As palavras do começo do `prompt`, já normalizadas: o eco pode trazê-las antes da lista. */
const PREAMBLE = ["names", "and", "terms", "that", "may", "appear"] as const;

/**
 * As palavras de um texto, do jeito que a regra do eco compara: sem acento, em minúsculas, e tudo o que
 * não é letra nem dígito vira separador.
 */
export function transcriptWords(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter((word) => word !== "");
}

/**
 * A transcrição é o `prompt` ecoado, inteiro ou em parte, e não a fala de quem ligou. O
 * `gpt-4o-mini-transcribe` devolve o próprio `prompt` quando o áudio é ambíguo (ruído, respiração).
 *
 * É eco quando, tirado o começo do `prompt` (se vier), o texto é quase todo termos do vocabulário: pelo
 * menos um termo, sobra de no máximo 10 % das palavras (ou 1), e, sem o começo do `prompt`, ao menos 3
 * termos distintos na ordem da lista. Um ou dois termos soltos, ou termos fora da ordem, são fala possível
 * e ficam (DESA-588, C2).
 */
export function echoesTranscriptionPrompt(text: string, vocabulary: readonly string[] | undefined): boolean {
  if (!vocabulary || vocabulary.length === 0) return false;
  const words = transcriptWords(text);
  if (words.length === 0) return false;
  const terms = vocabulary.map(transcriptWords);
  const withPreamble = PREAMBLE.every((word, index) => words[index] === word);
  const matched: number[] = [];
  let leftover = 0;
  for (let at = withPreamble ? PREAMBLE.length : 0; at < words.length; ) {
    let best = -1;
    for (let index = 0; index < terms.length; index += 1) {
      const term = terms[index]!;
      if (term.length === 0 || (best >= 0 && term.length <= terms[best]!.length)) continue;
      if (term.every((word, offset) => words[at + offset] === word)) best = index;
    }
    if (best < 0) {
      leftover += 1;
      at += 1;
      continue;
    }
    matched.push(best);
    at += terms[best]!.length;
  }
  if (matched.length === 0) return false;
  if (leftover > Math.max(1, Math.floor(0.1 * words.length))) return false;
  if (withPreamble) return true;
  return new Set(matched).size >= 3 && matched.every((index, position) => position === 0 || index >= matched[position - 1]!);
}
