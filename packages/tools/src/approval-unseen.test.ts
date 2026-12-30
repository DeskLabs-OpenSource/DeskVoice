import { describe, expect, it } from "vitest";
import { showUnseen } from "./approval";

describe("showUnseen", () => {
  it("mostra o caractere que inverte a leitura, o de controle e o de largura zero", () => {
    expect(showUnseen("Pagar \u202e001 a Ana\u0007\u200b")).toBe("Pagar <U+202E>001 a Ana<U+0007><U+200B>");
    expect(showUnseen("a\u{e0041}")).toBe("a<U+E0041>");
  });

  it("não mexe em texto comum: acento, quebra de linha, tabulação, emoji composto e árabe", () => {
    const text = "Olá, João!\n\t👩\u200d👧 مرحبا";
    expect(showUnseen(text)).toBe(text);
  });
});
