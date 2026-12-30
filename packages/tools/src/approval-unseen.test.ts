import { describe, expect, it } from "vitest";
import { showUnseen } from "./approval";

describe("showUnseen", () => {
  it("mostra o que muda a leitura sem aparecer", () => {
    expect(showUnseen("Pagar \u202e001 a Ana\u0007\u200b")).toBe("Pagar <U+202E>001 a Ana<U+0007><U+200B>");
    for (const code of [0x0d, 0x85, 0xad, 0x34f, 0x61c, 0x115f, 0x180e, 0x200c, 0x200d, 0x2028, 0x2029, 0x2066, 0x2800, 0x3164, 0xfe01, 0xfe0f, 0xfeff, 0xffa0, 0xfff9, 0xe0041, 0xe0100]) {
      expect(showUnseen(`a${String.fromCodePoint(code)}1`)).toBe(`a<U+${code.toString(16).toUpperCase().padStart(4, "0")}>1`);
    }
    expect(showUnseen("❤\ufe0f\ufe0f")).toBe("❤\ufe0f<U+FE0F>");
  });

  it("não mexe em texto comum: acento, quebra de linha, tabulação, emoji e árabe", () => {
    const text = "Olá, João! ¿Qué tal?\r\n\n\t👩\u200d👧 👩🏽\u200d💻 ❤\ufe0f\u200d🔥 1\ufe0f\u20e3 مرحبا";
    expect(showUnseen(text)).toBe(text);
  });
});
