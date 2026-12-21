"use client";

import { useEffect, useState } from "react";
import en from "../../../../i18n/en/settings";
import es from "../../../../i18n/es/settings";
import ptBR from "../../../../i18n/pt-BR/settings";
import { useDict } from "../../../../i18n/provider";
import { fill } from "../../../../i18n/locales";
import { useApi } from "../../../../ui/api";
import { businessHoursNotice } from "../../../../ui/business-hours-notice";
import { ActionStatus, useAction } from "../../../../ui/errors";
import { Button, Field, Notice, Panel, Select, Switch, TextInput } from "../../../../ui/kit";
import { useCanConfigure } from "../../../../ui/me";
import type { Setting } from "../../../../ui/types";
import { put } from "../setting-api";

/** O dia da semana em ISO, como o core lê (`business-hours.ts`): 1 é segunda e 7 é domingo. */
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
type Period = { weekdays: number[]; open: string; close: string };
type Schedule = { periods: Period[] };

// Faixa nova nasce no horário comercial de segunda a sexta: quem liga o horário de atendimento
// quase sempre quer isso, e é uma faixa só para ajustar.
const NEW_PERIOD: Period = { weekdays: [1, 2, 3, 4, 5], open: "09:00", close: "18:00" };

export default function CallsSettings() {
  const t = useDict(ptBR, en, es);
  const canConfigure = useCanConfigure();
  const inboundLimit = useApi<Setting<number>>("/settings/inbound.max_concurrent_calls");
  const onTimeout = useApi<Setting<"denied" | "approved">>("/settings/approvals.default_on_timeout");
  const voicemail = useApi<Setting<boolean>>("/settings/voicemail.enabled");
  const voicemailSeconds = useApi<Setting<number>>("/settings/voicemail.max_seconds");
  const voicemailLanguage = useApi<Setting<"pt-BR" | "en" | "es">>("/settings/voicemail.language");
  const businessHours = useApi<Setting<boolean>>("/settings/business_hours.enabled");
  const businessHoursSchedule = useApi<Setting<Schedule>>("/settings/business_hours.schedule");
  // O fuso é o da organização (o mesmo da janela de saída): a tela só mostra, não muda por aqui.
  const outboundPolicy = useApi<{ timezone: string }>("/outbound-policy");
  // A caixa postal só atende com a gravação ligada (decisão 0018): a tela diz quando ela está desligada.
  const privacy = useApi<{ recording: boolean }>(canConfigure ? "/privacy" : null);
  const saveInboundLimit = useAction();
  const saveOnTimeout = useAction();
  const saveVoicemail = useAction();
  const saveVoicemailSeconds = useAction();
  const saveVoicemailLanguage = useAction();
  const saveBusinessHours = useAction();
  const saveBusinessHoursSchedule = useAction();
  const [limit, setLimit] = useState("");
  const [maxSeconds, setMaxSeconds] = useState("");
  const [periods, setPeriods] = useState<Period[]>([]);

  useEffect(() => {
    const stored = businessHoursSchedule.data?.value;
    if (stored && Array.isArray(stored.periods)) setPeriods(stored.periods.map((period) => ({ ...period, weekdays: [...period.weekdays] })));
  }, [businessHoursSchedule.data]);

  const scheduleNotice = businessHoursNotice(businessHoursSchedule.data?.value?.periods, periods);

  const changePeriod = (index: number, change: Partial<Period>): void =>
    setPeriods((current) => current.map((period, position) => (position === index ? { ...period, ...change } : period)));
  const toggleWeekday = (index: number, weekday: number): void =>
    setPeriods((current) =>
      current.map((period, position) =>
        position === index
          ? { ...period, weekdays: period.weekdays.includes(weekday) ? period.weekdays.filter((day) => day !== weekday) : [...period.weekdays, weekday].sort((a, b) => a - b) }
          : period,
      ),
    );

  useEffect(() => {
    if (inboundLimit.data?.value != null) setLimit(String(inboundLimit.data.value));
  }, [inboundLimit.data]);
  useEffect(() => {
    if (voicemailSeconds.data?.value != null) setMaxSeconds(String(voicemailSeconds.data.value));
  }, [voicemailSeconds.data]);

  return (
    <>
      <Panel title={t.inboundLimitTitle} description={t.inboundLimitLead}>
        <form
          className="grid max-w-md gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void saveInboundLimit.run(() => put("inbound.max_concurrent_calls", Number(limit))).then(inboundLimit.reload);
          }}
        >
          <Field label={t.inboundLimit} hint={t.inboundLimitHint}>
            <TextInput mono type="number" min={1} max={50} step={1} disabled={!canConfigure} value={limit} onChange={(event) => setLimit(event.target.value)} required />
          </Field>
          {canConfigure ? (
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" busy={saveInboundLimit.busy}>
                {t.saveInboundLimit}
              </Button>
              <ActionStatus action={saveInboundLimit} />
            </div>
          ) : null}
        </form>
      </Panel>

      <Panel title={t.voicemailTitle} description={t.voicemailLead}>
        <div className="grid max-w-md gap-4">
          <Notice>
            {t.voicemailTerms.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </Notice>
          <Switch
            label={t.voicemailSwitch}
            disabled={!canConfigure || saveVoicemail.busy}
            checked={voicemail.data?.value === true}
            onChange={(next) => void saveVoicemail.run(() => put("voicemail.enabled", next)).then(voicemail.reload)}
          />
          <ActionStatus action={saveVoicemail} />
          {voicemail.data?.value === true && privacy.data?.recording === false ? <Notice tone="warn">{t.voicemailNeedsRecording}</Notice> : null}
          <Field label={t.voicemailLanguage} hint={t.voicemailLanguageHint}>
            <Select
              disabled={!canConfigure}
              value={voicemailLanguage.data?.value ?? "pt-BR"}
              onChange={(event) => void saveVoicemailLanguage.run(() => put("voicemail.language", event.target.value)).then(voicemailLanguage.reload)}
            >
              <option value="pt-BR">{t.voicemailLanguages["pt-BR"]}</option>
              <option value="en">{t.voicemailLanguages.en}</option>
              <option value="es">{t.voicemailLanguages.es}</option>
            </Select>
          </Field>
          <ActionStatus action={saveVoicemailLanguage} />
          <form
            className="grid gap-4 border-t border-line pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              void saveVoicemailSeconds.run(() => put("voicemail.max_seconds", Number(maxSeconds))).then(voicemailSeconds.reload);
            }}
          >
            <Field label={t.voicemailMaxSeconds} hint={t.voicemailMaxSecondsHint}>
              <TextInput mono type="number" min={5} max={300} step={1} disabled={!canConfigure} value={maxSeconds} onChange={(event) => setMaxSeconds(event.target.value)} required />
            </Field>
            {canConfigure ? (
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" busy={saveVoicemailSeconds.busy}>
                  {t.saveVoicemail}
                </Button>
                <ActionStatus action={saveVoicemailSeconds} />
              </div>
            ) : null}
          </form>
        </div>
      </Panel>

      <Panel title={t.businessHoursTitle} description={t.businessHoursLead}>
        <div className="grid max-w-2xl gap-4">
          <Switch
            label={t.businessHoursSwitch}
            disabled={!canConfigure || saveBusinessHours.busy}
            checked={businessHours.data?.value === true}
            onChange={(next) => void saveBusinessHours.run(() => put("business_hours.enabled", next)).then(businessHours.reload)}
          />
          <ActionStatus action={saveBusinessHours} />
          <p className="text-sm text-muted">{fill(t.businessHoursTimezone, { zone: outboundPolicy.data?.timezone ?? "America/Sao_Paulo" })}</p>
          {/* O aviso olha o que está salvo, que é o que vale na ligação, e não só o que a tela mostra. */}
          {scheduleNotice === "empty" ? <Notice tone="warn">{t.businessHoursEmpty}</Notice> : null}
          {scheduleNotice === "unsaved" ? <Notice tone="warn">{t.businessHoursUnsaved}</Notice> : null}
          {periods.map((period, index) => (
            <div key={index} className="grid gap-3 rounded-xs border border-line p-3">
              <div className="flex flex-wrap gap-3">
                {WEEKDAYS.map((weekday) => (
                  <label key={weekday} className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      disabled={!canConfigure}
                      checked={period.weekdays.includes(weekday)}
                      onChange={() => toggleWeekday(index, weekday)}
                    />
                    {t.businessHoursWeekdays[weekday - 1]}
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <Field label={t.businessHoursOpen}>
                  <TextInput mono type="time" disabled={!canConfigure} value={period.open} onChange={(event) => changePeriod(index, { open: event.target.value })} required />
                </Field>
                <Field label={t.businessHoursClose}>
                  <TextInput mono type="time" disabled={!canConfigure} value={period.close} onChange={(event) => changePeriod(index, { close: event.target.value })} required />
                </Field>
                {canConfigure ? (
                  <Button variant="ghost" onClick={() => setPeriods((current) => current.filter((_, position) => position !== index))}>
                    {t.businessHoursRemove}
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
          {canConfigure ? (
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="secondary" onClick={() => setPeriods((current) => [...current, NEW_PERIOD])}>
                {t.businessHoursAdd}
              </Button>
              <Button
                variant="primary"
                busy={saveBusinessHoursSchedule.busy}
                onClick={() => void saveBusinessHoursSchedule.run(() => put("business_hours.schedule", { periods })).then(businessHoursSchedule.reload)}
              >
                {t.businessHoursSave}
              </Button>
              <ActionStatus action={saveBusinessHoursSchedule} />
            </div>
          ) : null}
        </div>
      </Panel>

      <Panel title={t.approvalTitle} description={t.approvalLead}>
        <div className="grid max-w-md gap-3">
          <Field label={t.approvalChoice}>
            <Select
              disabled={!canConfigure}
              value={onTimeout.data?.value ?? "denied"}
              onChange={(event) => void saveOnTimeout.run(() => put("approvals.default_on_timeout", event.target.value)).then(onTimeout.reload)}
            >
              <option value="denied">{t.approvalDenied}</option>
              <option value="approved">{t.approvalApproved}</option>
            </Select>
          </Field>
          {onTimeout.data?.value === "approved" ? <Notice tone="warn">{t.approvalWarning}</Notice> : null}
          <ActionStatus action={saveOnTimeout} />
        </div>
      </Panel>
    </>
  );
}
