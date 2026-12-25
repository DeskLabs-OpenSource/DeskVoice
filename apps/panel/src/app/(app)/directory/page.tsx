"use client";

import type { DirectoryEntry, DirectoryInput } from "@deskvoice/core";
import { useState } from "react";
import Link from "next/link";
import ptBR from "../../../i18n/pt-BR/directory";
import en from "../../../i18n/en/directory";
import es from "../../../i18n/es/directory";
import { useDict } from "../../../i18n/provider";
import { api, useApi } from "../../../ui/api";
import { ActionStatus, useAction, useErrorText } from "../../../ui/errors";
import { Badge, Button, Field, Notice, PageHeader, Panel, Skeleton, TextArea, TextInput } from "../../../ui/kit";
import { useCanConfigure, useSupportSession } from "../../../ui/me";

const empty: DirectoryInput = { name: "", category: "", city: "", state: "SP", phone: "", address: "", keywords: "", description: "", source: "", published: false };
const fields = ["name", "category", "city", "state", "phone", "address", "keywords", "source"] as const;
const maxLength = { name: 150, category: 100, city: 100, state: 2, phone: 30, address: 250, keywords: 250, source: 300 };

export default function DirectoryPage() {
  const t = useDict(ptBR, en, es);
  const canConfigure = useCanConfigure();
  const support = useSupportSession();
  const errorText = useErrorText();
  const action = useAction();
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(0);
  const [form, setForm] = useState<DirectoryInput | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const list = useApi<{ items: DirectoryEntry[]; more: boolean }>(support ? null : `/directory?term=${encodeURIComponent(term)}&page=${page}`);
  const items = list.data?.items ?? [];
  const close = () => { setForm(null); setEditing(null); };
  return (
    <>
      <PageHeader title={t.title} lead={t.lead} actions={canConfigure && !support && <Button variant="primary" onClick={() => { setEditing(null); setForm({ ...empty }); }}>{t.create}</Button>} />
      <Notice><Link href="/agents" className="underline">{t.configure}</Link></Notice>
      <ActionStatus action={action} />
      {form && canConfigure && !support ? (
        <Panel title={editing ? t.edit : t.create}>
          <form className="grid gap-4" onSubmit={(event) => {
            event.preventDefault();
            void action.run(() => api(editing ? `/directory/${editing}` : "/directory", { method: editing ? "PUT" : "POST", body: form })).then((ok) => { if (ok) { close(); list.reload(); } });
          }}>
            <div className="grid gap-3 md:grid-cols-2">
              {fields.map((field) => <Field key={field} label={t[field]}>
                <TextInput value={form[field]} maxLength={maxLength[field]} required={field !== "address" && field !== "keywords"} type={field === "phone" ? "tel" : "text"} onChange={(event) => setForm({ ...form, [field]: field === "state" ? event.target.value.toUpperCase() : event.target.value })} />
              </Field>)}
            </div>
            <Field label={t.description} hint={t.descriptionHint}>
              <TextArea rows={4} maxLength={500} value={form.description ?? ""} placeholder={t.descriptionPlaceholder} onChange={(event) => setForm({ ...form, description: event.target.value })} />
            </Field>
            <label className="flex items-center gap-2"><input type="checkbox" checked={form.published} onChange={(event) => setForm({ ...form, published: event.target.checked })} />{t.publish}</label>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" type="submit" busy={action.busy}>{t.save}</Button><Button onClick={close} disabled={action.busy}>{t.cancel}</Button>
            </div>
          </form>
        </Panel>
      ) : null}
      {!support ? <Field label={t.search}><TextInput value={term} maxLength={150} onChange={(event) => { setTerm(event.target.value); setPage(0); }} /></Field> : null}
      {list.error ? <Notice tone="fail">{errorText(list.error)}</Notice> : null}
      {!list.data && !list.error && !support ? <Skeleton /> : null}
      {list.data && items.length === 0 ? <Notice>{t.empty}</Notice> : null}
      <div className="grid gap-3">
        {items.map((item) => (
          <Panel key={item.id} title={item.name} actions={<Badge tone={item.published ? "ok" : "neutral"}>{item.published ? t.published : t.draft}</Badge>}>
            <div className="grid gap-1">
              <p className="text-muted">{item.category} · {item.city}/{item.state}</p>
              <a className="font-bold underline" href={`tel:${item.phone}`}>{item.phone}</a>
              {item.address && <p>{item.address}</p>}
              {item.description && <div className="mt-1"><p className="text-sm font-bold">{t.descriptionHeading}</p><p className="whitespace-pre-wrap break-words">{item.description}</p></div>}
              <p className="text-sm text-muted">{t.source}: {item.source}</p>
            </div>
            {canConfigure && !support ? <div className="mt-3 flex flex-wrap gap-2">
              <Button disabled={action.busy} onClick={() => { setEditing(item.id); setForm({ name: item.name, category: item.category, city: item.city, state: item.state, phone: item.phone, address: item.address, keywords: item.keywords, description: item.description, source: item.source, published: item.published }); }}>{t.edit}</Button>
              <Button variant="danger" disabled={action.busy} onClick={() => setConfirming(item.id)}>{t.remove}</Button>
            </div> : null}
            {confirming === item.id && canConfigure && !support ? <Notice tone="warn">
              <p>{t.confirm} <strong>{item.name}</strong></p>
              <div className="flex gap-2">
                <Button variant="danger" busy={action.busy} onClick={() => void action.run(() => api(`/directory/${item.id}`, { method: "DELETE" })).then((ok) => { if (ok) { setConfirming(null); if (editing === item.id) close(); list.reload(); } })}>{t.remove}</Button>
                <Button disabled={action.busy} onClick={() => setConfirming(null)}>{t.cancel}</Button>
              </div>
            </Notice> : null}
          </Panel>
        ))}
      </div>
      {list.data && <div className="flex gap-2"><Button disabled={page === 0} onClick={() => setPage(page - 1)}>{t.previous}</Button><Button disabled={!list.data.more} onClick={() => setPage(page + 1)}>{t.next}</Button></div>}
    </>
  );
}
