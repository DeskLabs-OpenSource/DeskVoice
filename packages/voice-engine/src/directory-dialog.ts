import { directoryState, DIRECTORY_STATE_NAMES, DIRECTORY_DESCRIPTION_MAX } from "@deskvoice/core";
import { z } from "zod";

/** Guia Mais: a coleta dos três dados não depende da memória de um modelo pequeno.
 * Só há chamadas ao cadastro por ferramenta habilitada; nada é buscado fora dele. */
type Search = { term: string; state: string; city: string };
type Action = { type: "say"; text: string } | { type: "search"; args: Search };
const recoverySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("confirm_city"), city: z.string().min(1).max(100) }),
  z.object({ kind: z.literal("confirm_business"), choices: z.array(z.object({ name: z.string().min(1).max(150), category: z.string().max(100) })).min(1).max(3) }),
  z.object({ kind: z.literal("repeat_city") }),
  z.object({ kind: z.literal("repeat_term") }),
]);
const resultSchema = z.object({
  ok: z.boolean(),
  data: z.object({
    recovery: recoverySchema.optional(),
    entries: z.array(z.object({
      name: z.string().min(1).max(150),
      phone: z.string().regex(/^\+?[0-9]{8,15}$/),
      address: z.string().max(250),
      description: z.string().max(DIRECTORY_DESCRIPTION_MAX).optional(),
    })).optional(),
  }).optional(),
});
type Entry = NonNullable<NonNullable<z.infer<typeof resultSchema>["data"]>["entries"]>[number];
const clean = (text: string) => text.trim().replace(/[.!?;,]+$/g, "").trim();
const fold = (text: string) => clean(text).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ");
const speak = (text: string): Action => ({ type: "say", text });
const TERM = "Qual empresa ou serviço você procura?";
const STATE = "Em qual estado?";
const CITY = "Em qual cidade?";
const OTHER = "Deseja procurar outra empresa ou serviço?";
const notAnswer = /^(?:oi|ola|bom|boa|bom dia|boa tarde|boa noite|teste|testando|sim|nao|aham|ta|ok|beleza|certo|e ai|nao sei|nao entendi|como assim|repete|repita|pode repetir|qual|onde)$/;
const reserved = /\b(?:cadastro|cadastrar|publicar|anunciar|anuncio|plano|pagamento|atendente|atendimento humano|falar com|gravacao|gravar|encerrar|desligar|tchau|adeus|ate logo|obrigad[oa])\b/;
const newSearch = /^(?:nova busca|outra busca|novo local|outra cidade|outro estado|mudar (?:de )?(?:cidade|estado|localidade)|buscar outra cidade)$/;
const plausible = (value: string, max: number) => value.length >= 2 && value.length <= max && /\p{L}/u.test(value) && !notAnswer.test(fold(value));
const termOf = (text: string) => clean(text)
  .replace(/^(?:eu )?(?:gostaria de|queria|quero|preciso de|procuro|busco|procurar|buscar|me passa|me passe|me dê|qual é)\s+/i, "")
  .replace(/^(?:saber |encontrar |o )?(?:telefone|número|contato|endereço)\s+(?:de|da|do)\s+/i, "")
  .replace(/^(?:uma?|a|o)\s+/i, "").trim();
const cityOf = (text: string) => clean(text).replace(/^(?:na |no |em |cidade de |município de )+/i, "").trim();
const phoneSpeech = (phone: string) => {
  const digits = phone.replace(/^\+55(?=\d{10,11}$)/, "").replace(/\D/g, "");
  const numbers = ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove"];
  return digits.split("").map(digit => numbers[Number(digit)]).join(", ");
};

export class DirectoryDialogue {
  private term = "";
  private state = "";
  private city = "";
  private choices: Entry[] = [];
  private phase: "collect" | "choose" | "another" | "retry" | "free" | "confirm_city" | "confirm_business" = "collect";
  private suggestedCity = "";
  private suggestedBusinesses: { name: string; category: string }[] = [];
  private lastContact = "";

  handle(raw: string): Action | undefined {
    const text = clean(raw);
    const normalized = fold(text);
    // Pedidos fora da consulta, como cadastro ou parar gravação, continuam com o Ollama.
    // Não reutilize a coleta em uma conversa de cadastro.
    if (reserved.test(normalized)) { this.phase = "free"; return; }
    if (newSearch.test(normalized)) {
      this.city = "";
      this.choices = [];
      this.phase = "collect";
      if (/^(?:nova busca|outra busca)$/.test(normalized)) {
        this.state = this.term = "";
        return speak(TERM);
      }
      if (!normalized.includes("cidade")) this.state = "";
      return !this.term ? speak(TERM) : !this.state ? speak(STATE) : speak(CITY);
    }
    if (this.phase === "free") return;
    const yes = /^(?:sim|isso|isso mesmo|correto|certo|exato|e essa|e esse|pode)$/;
    const no = /^(?:nao|nao e|nao e essa|nao e esse|outra|outro)$/;
    if (this.phase === "confirm_city") {
      if (yes.test(normalized) || normalized === fold(this.suggestedCity)) {
        this.city = this.suggestedCity;
        return this.search();
      }
      if (no.test(normalized)) {
        this.city = "";
        this.phase = "collect";
        return speak(CITY);
      }
      return speak(this.cityQuestion());
    }
    if (this.phase === "confirm_business") {
      if (no.test(normalized)) {
        this.term = "";
        this.phase = "collect";
        return speak(TERM);
      }
      const index = this.suggestedBusinesses.length === 1 && yes.test(normalized) ? 0
        : /^(?:opcao )?(?:1|um|primeir[ao])$/.test(normalized) ? 0
        : /^(?:opcao )?(?:2|dois|segund[ao])$/.test(normalized) ? 1
        : /^(?:opcao )?(?:3|tres|terceir[ao])$/.test(normalized) ? 2
        : this.suggestedBusinesses.findIndex(entry => fold(entry.name) === normalized);
      const selected = this.suggestedBusinesses[index];
      if (selected) {
        this.term = selected.name;
        return this.search();
      }
      return speak(this.businessQuestion());
    }
    if (this.phase === "choose") {
      const index = /^(?:opcao )?(?:1|um|primeir[ao])$/.test(normalized) ? 0
        : /^(?:opcao )?(?:2|dois|segund[ao])$/.test(normalized) ? 1
          : /^(?:opcao )?(?:3|tres|terceir[ao])$/.test(normalized) ? 2
            : this.choices.findIndex(entry => fold(entry.name) === normalized);
      const entry = this.choices[index];
      return entry ? this.contact(entry) : speak(this.choiceQuestion());
    }
    if (this.phase === "retry") {
      if (/^(?:sim|pode|tente|tentar de novo|tente novamente)$/.test(normalized)) {
        return this.search();
      }
      if (normalized === "nao") { this.phase = "free"; return; }
      this.term = "";
      this.phase = "collect";
    }
    if (this.phase === "another") {
      if (/^(?:repete|repita|repetir|pode repetir|repete o telefone|repita o telefone)$/.test(normalized) && this.lastContact) return speak(this.lastContact);
      if (normalized === "nao") { this.phase = "free"; return; }
      this.phase = "collect";
      this.term = "";
      if (/^(?:sim|pode|quero)$/.test(normalized)) return speak(TERM);
    }
    if (!this.term) {
      if (notAnswer.test(normalized)) return speak(TERM);
      const term = termOf(text);
      if (!plausible(term, 150)) return speak(TERM);
      // Se a pessoa der os três de uma vez, aceite o formato "farmácia em Cidade, Estado".
      const all = /^(.*?)\s+em\s+(.+),\s*([^,]+)$/i.exec(term);
      const state = all && directoryState(clean(all[3]!));
      if (all && state && plausible(all[1]!, 150) && plausible(all[2]!, 100)) {
        this.term = clean(all[1]!);
        this.city = clean(all[2]!);
        this.state = DIRECTORY_STATE_NAMES[state];
      } else {
        const location = /^(.*?)\s+em\s+(.+)$/i.exec(term);
        if (location && plausible(location[1]!, 150) && plausible(location[2]!, 100)) {
          this.term = clean(location[1]!);
          const namedState = directoryState(location[2]!);
          if (namedState) this.state = DIRECTORY_STATE_NAMES[namedState];
          else this.city = clean(location[2]!);
        } else {
          this.term = term;
        }
      }
    } else if (!this.state) {
      const parts = text.split(",").map(clean);
      const first = parts.length === 2 ? directoryState(parts[0]!) : undefined;
      const last = parts.length === 2 ? directoryState(parts[1]!) : undefined;
      if (first && plausible(parts[1]!, 100)) {
        this.state = DIRECTORY_STATE_NAMES[first];
        this.city = parts[1]!;
      } else if (last && plausible(parts[0]!, 100)) {
        this.state = DIRECTORY_STATE_NAMES[last];
        this.city = parts[0]!;
      } else {
        const spokenState = directoryState(text.replace(/^(?:em|no|na)\s+/i, ""));
        if (!spokenState) return speak(STATE);
        this.state = DIRECTORY_STATE_NAMES[spokenState];
      }
    } else if (!this.city) {
      const city = cityOf(text);
      if (!plausible(city, 100)) return speak(CITY);
      this.city = city;
    }
    return !this.state ? speak(STATE) : !this.city ? speak(CITY) : this.search();
  }

  private search(): Action {
    this.phase = "collect";
    return { type: "search", args: { term: this.term, state: this.state, city: this.city } };
  }

  result(value: unknown): Action {
    const parsed = resultSchema.safeParse(value);
    const entries = parsed.success && parsed.data.ok ? parsed.data.data?.entries : undefined;
    if (!entries) {
      this.phase = "retry";
      return speak("Não consegui consultar o guia agora. Deseja tentar novamente?");
    }
    this.lastContact = "";
    this.choices = entries.slice(0, 3);
    if (!this.choices.length) {
      const recovery = parsed.success ? parsed.data.data?.recovery : undefined;
      if (recovery?.kind === "confirm_city") {
        this.suggestedCity = recovery.city;
        this.phase = "confirm_city";
        return speak(this.cityQuestion());
      }
      if (recovery?.kind === "confirm_business") {
        this.suggestedBusinesses = recovery.choices;
        this.phase = "confirm_business";
        return speak(this.businessQuestion());
      }
      if (recovery?.kind === "repeat_city") {
        this.city = "";
        this.phase = "collect";
        return speak("Não consegui localizar a cidade. Pode repetir o nome da cidade?");
      }
      if (recovery?.kind === "repeat_term") {
        this.term = "";
        this.phase = "collect";
        return speak("Não localizei esse nome. Pode repetir a empresa ou dizer o tipo de serviço?");
      }
      this.phase = "another";
      return speak("Não encontrei um cadastro publicado nessa cidade para esse serviço. " + OTHER);
    }
    if (this.choices.length === 1) return this.contact(this.choices[0]!);
    this.phase = "choose";
    return speak(this.choiceQuestion());
  }

  private cityQuestion(): string {
    return "Você quis dizer " + this.suggestedCity + "?";
  }
  private businessQuestion(): string {
    if (this.suggestedBusinesses.length === 1) {
      const entry = this.suggestedBusinesses[0]!;
      return "Não localizei o nome exato. Nessa cidade temos " + entry.name + ", segmento " + entry.category + ". É essa empresa que você procura?";
    }
    return "Não localizei o nome exato. Nessa cidade temos estes cadastros: " +
      this.suggestedBusinesses.map((entry, i) => `opção ${i + 1}, ${entry.name}, ${entry.category}`).join(". ") + ". É algum desses?";
  }
  private choiceQuestion(): string {
    return "Encontrei estas opções: " + this.choices.map((entry, i) => `opção ${i + 1}, ${entry.name}`).join(". ") + ". Qual você prefere?";
  }

  private contact(entry: Entry): Action {
    this.phase = "another";
    this.lastContact = entry.name + ". Telefone: " + phoneSpeech(entry.phone) + "." +
      (entry.address ? " Endereço: " + entry.address + "." : "") +
      (entry.description?.trim() ? " Produtos e serviços cadastrados: " + entry.description.trim().replace(/[.!?]+$/g, "") + "." : "") + " " + OTHER;
    return speak(this.lastContact);
  }
}
