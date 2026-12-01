import { useT } from "../i18n";

export type AgentState = "working" | "tool" | "needs_input" | "done" | "error";

export interface AgentActivity {
  state: AgentState;
  name?: string;
  project?: string;
  window?: number;
  detail?: string;
  ask?: { id: number; tool?: string; detail?: string; questions?: { question: string; options: string[] }[] };
  cancelled?: number;
}

export function AgentPanel({ activity, picks, onPick, onOpen, onDismiss, onAnswer }: { activity: AgentActivity; picks: number[]; onPick: (choices: number[]) => void; onOpen: () => void; onDismiss: () => void; onAnswer: (allow: boolean, choices?: number[]) => void }) {
  const t = useT();
  const { ask } = activity;
  const questions = ask?.questions;
  const step = picks.length;
  const current = questions?.[step];
  const options = current?.options;
  const choose = (i: number) => {
    const next = [...picks, i];
    if (questions && next.length >= questions.length) onAnswer(true, next);
    else onPick(next);
  };
  return (
    <>
      <div className="agent-panel-head">
        <div className="agent-panel-text">
          <b>{activity.name ?? t("agent.default")}</b>
          <span>{activity.project ? `${t(`agent.${activity.state}`)} · ${activity.project}` : t(`agent.${activity.state}`)}</span>
        </div>
        <span className={`agent-dot ${activity.state}`} />
      </div>
      {ask && current && options && (
        <div className="agent-ask">
          <span className="agent-ask-text">
            {questions!.length > 1 && <em className="agent-step">{step + 1}/{questions!.length}</em>}
            {current.question}
          </span>
          <div className="agent-options">
            {options.map((label, i) => (
              <button key={i} className="agent-btn agent-option" onClick={() => choose(i)}>{label}</button>
            ))}
          </div>
        </div>
      )}
      {ask && !questions && (
        <div className="agent-ask">
          {ask.tool && <b>{ask.tool}</b>}
          {ask.detail && <code>{ask.detail}</code>}
        </div>
      )}
      {!ask && activity.detail && (
        <div className="agent-ask">
          <span className="agent-ask-text">{activity.detail}</span>
        </div>
      )}
      {!questions && <div className="agent-panel-actions">
        {ask ? (
          <>
            <button className="agent-btn primary" onClick={() => onAnswer(true)}>{t("agent.allow")}</button>
            <button className="agent-btn" onClick={() => onAnswer(false)}>{t("agent.deny")}</button>
          </>
        ) : null}
        <button className={`agent-btn${ask ? "" : " primary"}`} onClick={onOpen} disabled={!activity.window}>{t("agent.open")}</button>
        {!ask && <button className="agent-btn" onClick={onDismiss}>{t("agent.dismiss")}</button>}
      </div>}
    </>
  );
}
