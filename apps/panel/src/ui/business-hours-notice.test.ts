import { describe, expect, it } from "vitest";
import { businessHoursNotice } from "./business-hours-notice";

describe("aviso do horário de atendimento (PR 825)", () => {
  const comercial = { weekdays: [1, 2, 3, 4, 5], open: "09:00", close: "18:00" };

  it("nada salvo: avisa que o horário não vale, mesmo com uma faixa na tela que ainda não foi salva", () => {
    expect(businessHoursNotice(null, [])).toBe("empty");
    expect(businessHoursNotice(undefined, [comercial])).toBe("empty");
    expect(businessHoursNotice([], [comercial])).toBe("empty");
  });

  it("a tela mostra outra coisa que o salvo: avisa que ainda vale o salvo", () => {
    expect(businessHoursNotice([comercial], [{ ...comercial, close: "17:00" }])).toBe("unsaved");
    expect(businessHoursNotice([comercial], [])).toBe("unsaved");
    expect(businessHoursNotice([comercial], [comercial, comercial])).toBe("unsaved");
  });

  it("a tela mostra o salvo: sem aviso, mesmo com as chaves e os dias em outra ordem", () => {
    expect(businessHoursNotice([{ close: "18:00", open: "09:00", weekdays: [5, 4, 3, 2, 1] }], [comercial])).toBeNull();
  });
});
