import { describe, expect, it } from "vitest";
import { DirectoryDialogue } from "./directory-dialog";

const search = { type: "search", args: { term: "farmácia", state: "São Paulo", city: "João Ramalho" } };
const results = { ok: true, data: { entries: [{ name: "Farmácia Teste", phone: "+5518990000000", address: "Rua de Teste" }] } };

describe("Guia Mais: diálogo comercial guiado", () => {
  it("guarda empresa, estado e cidade em turnos separados e só então busca", () => {
    const d = new DirectoryDialogue();
    expect(d.handle("farmácia")).toEqual({ type: "say", text: "Em qual estado?" });
    expect(d.handle("farmacia")).toEqual({ type: "say", text: "Em qual estado?" });
    expect(d.handle("São Paulo.")).toEqual({ type: "say", text: "Em qual cidade?" });
    expect(d.handle("João Ramalho.")).toEqual(search);
    expect(d.result(results)).toEqual({ type: "say", text: "Farmácia Teste. Telefone: um, oito, nove, nove, zero, zero, zero, zero, zero, zero, zero. Endereço: Rua de Teste. Deseja procurar outra empresa ou serviço?" });
    expect(d.handle("sim")).toEqual({ type: "say", text: "Qual empresa ou serviço você procura?" });
    expect(d.handle("mercado")).toMatchObject({ type: "search", args: { term: "mercado", state: "São Paulo", city: "João Ramalho" } });
  });

  it("aceita os três dados juntos", () => {
    expect(new DirectoryDialogue().handle("farmácia em João Ramalho, São Paulo.")).toEqual(search);
  });

  it("aproveita a cidade que já veio junto com o serviço", () => {
    const d = new DirectoryDialogue();
    expect(d.handle("farmácia em João Ramalho")).toMatchObject({ text: "Em qual estado?" });
    expect(d.handle("São Paulo")).toEqual(search);
    const other = new DirectoryDialogue();
    other.handle("farmácia");
    expect(other.handle("São Paulo, João Ramalho")).toEqual(search);
  });

  it("não busca ao ouvir ruído, teste ou estado desconhecido", () => {
    const d = new DirectoryDialogue();
    expect(d.handle("teste")).toMatchObject({ type: "say" });
    expect(d.handle("farmácia")).toMatchObject({ type: "say" });
    expect(d.handle("não sei")).toEqual({ type: "say", text: "Em qual estado?" });
    expect(d.handle("São Paulo")).toMatchObject({ type: "say" });
    expect(d.handle("não entendi")).toEqual({ type: "say", text: "Em qual cidade?" });
    expect(d.handle("João Ramalho")).toEqual(search);
  });

  it("não inventa contato, pede outra busca e aceita mudança de local", () => {
    const d = new DirectoryDialogue();
    d.handle("farmácia em João Ramalho, São Paulo");
    expect(d.result({ ok: true, data: { entries: [] } })).toMatchObject({ text: expect.stringContaining("Não encontrei") });
    expect(d.handle("outra cidade")).toMatchObject({ text: "Em qual cidade?" });
    expect(d.handle("Marília")).toMatchObject({ type: "search", args: { term: "farmácia", state: "São Paulo", city: "Marília" } });
  });

  it("recupera cidade e nome mal transcritos com duas confirmações explícitas", () => {
    const d = new DirectoryDialogue();
    d.handle("alfas eu");
    d.handle("São Paulo");
    expect(d.handle("João Hamal")).toEqual({ type: "search", args: { term: "alfas eu", state: "São Paulo", city: "João Hamal" } });
    expect(d.result({ ok: true, data: { entries: [], recovery: { kind: "confirm_city", city: "João Ramalho" } } })).toMatchObject({ text: "Você quis dizer João Ramalho?" });
    expect(d.handle("sim")).toEqual({ type: "search", args: { term: "alfas eu", state: "São Paulo", city: "João Ramalho" } });
    expect(d.result({ ok: true, data: { entries: [], recovery: { kind: "confirm_business", choices: [{ name: "Alfa Cell", category: "Celulares" }] } } })).toMatchObject({ text: expect.stringContaining("É essa empresa") });
    expect(d.handle("sim")).toEqual({ type: "search", args: { term: "Alfa Cell", state: "São Paulo", city: "João Ramalho" } });
    expect(d.result(results)).toMatchObject({ text: expect.stringContaining("Telefone:") });
  });

  it("não consulta uma empresa sugerida se a pessoa negar", () => {
    const d = new DirectoryDialogue();
    d.handle("empresa em João Ramalho, São Paulo");
    d.result({ ok: true, data: { entries: [], recovery: { kind: "confirm_business", choices: [{ name: "Alfa Cell", category: "Celulares" }] } } });
    expect(d.handle("não")).toEqual({ type: "say", text: "Qual empresa ou serviço você procura?" });
    expect(d.handle("farmácia")).toEqual(search);
  });

  it("fala a descrição publicada só do contato encontrado e omite campo vazio", () => {
    const d = new DirectoryDialogue();
    d.handle("farmácia em João Ramalho, São Paulo");
    const entry = results.data.entries[0]!;
    expect(d.result({ ok: true, data: { entries: [{ ...entry, description: "Medicamentos e entrega em domicílio." }] } })).toMatchObject({
      text: expect.stringContaining("Produtos e serviços cadastrados: Medicamentos e entrega em domicílio."),
    });
    const empty = new DirectoryDialogue();
    empty.handle("farmácia em João Ramalho, São Paulo");
    expect(empty.result({ ok: true, data: { entries: [{ ...entry, description: "" }] } })).not.toMatchObject({
      text: expect.stringContaining("Produtos e serviços cadastrados"),
    });
  });

  it("oferece até três resultados e fala somente o contato escolhido", () => {
    const d = new DirectoryDialogue();
    d.handle("farmácia em João Ramalho, São Paulo");
    const entries = [...results.data.entries, { name: "Outra Farmácia", phone: "+5518991111111", address: "" }, { name: "Terceira", phone: "+5518992222222", address: "" }, { name: "Quarta", phone: "+5518993333333", address: "" }];
    const response = d.result({ ok: true, data: { entries } });
    expect(response).toMatchObject({ text: expect.stringContaining("Outra Farmácia") });
    expect(response).not.toMatchObject({ text: expect.stringContaining("Quarta") });
    expect(d.handle("dois")).toMatchObject({ text: expect.stringContaining("Outra Farmácia. Telefone:") });
  });

  it("mantém cadastro, encerramento e gravação com o cérebro, sem executar busca", () => {
    for (const text of ["quero cadastrar minha empresa", "pare de gravar", "quero falar com Emerson", "tchau"]) {
      expect(new DirectoryDialogue().handle(text)).toBeUndefined();
    }
    const d = new DirectoryDialogue();
    d.handle("farmácia");
    expect(d.handle("quero cadastrar")).toBeUndefined();
    expect(d.handle("Minha empresa")).toBeUndefined();
    expect(d.handle("nova busca")).toMatchObject({ text: "Qual empresa ou serviço você procura?" });
  });

  it("permite repetir uma pesquisa se a ferramenta falhar, sem inventar contato", () => {
    const d = new DirectoryDialogue();
    d.handle("farmácia em João Ramalho, São Paulo");
    expect(d.result({ ok: false })).toMatchObject({ text: expect.stringContaining("tentar novamente") });
    expect(d.handle("sim")).toEqual(search);
  });
});
