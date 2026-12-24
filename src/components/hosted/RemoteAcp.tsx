import { useEffect, useRef, useState } from 'react';
import type { AcpSnapshot } from '@/types/remoteAcp';
import { useLanguageStore } from '@/stores/languageStore';
import styles from './remoteAcp.module.css';

import { acpCall } from './acpClient';
export default function RemoteAcp({ dismiss }: { dismiss: () => void }) {
  const zh = useLanguageStore((s) => s.language.startsWith('zh'));
  const t = (cn: string, en: string) => (zh ? cn : en);
  const dialog = useRef<HTMLDialogElement>(null);
  const [session, setSession] = useState<AcpSnapshot>();
  const [waiting, wait] = useState(false);
  const [error, setError] = useState('');
  const [input, setInput] = useState('');
  const [file, setFile] = useState<{ name: string; text: string }>();
  const [consent, setConsent] = useState(false);
  const [preview, setPreview] = useState<string>();
  const current = useRef<string>('');
  const alive = useRef(true);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    alive.current = true;
    el.showModal();
    return () => {
      alive.current = false;
      el.close();
      if (current.current) void acpCall({ action: 'close', id: current.current }).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!session) return;
    let stopped = false;
    let timer: number;
    async function poll(snapshot: AcpSnapshot) {
      try {
        const next = await acpCall({
          action: 'poll',
          id: snapshot.id,
          revision: snapshot.revision,
        });
        if (!stopped && next) {
          setSession((prev) => (prev && next.revision > prev.revision ? next : prev));
          return;
        }
      } catch (failure) {
        if (stopped) return;
        if (failure instanceof Error && ['401', '403', '404'].includes(failure.message)) {
          setSession(undefined);
          current.current = '';
          setFile(undefined);
          setConsent(false);
          setPreview(undefined);
          setInput('');
        }
        if (!stopped)
          setError(
            zh ? '连接已中断，请关闭后重新连接。' : 'Connection interrupted. Close and reconnect.',
          );
        return;
      }
      if (!stopped)
        timer = window.setTimeout(() => void poll(snapshot), snapshot.busy ? 350 : 10000);
    }
    timer = window.setTimeout(() => void poll(session), session.busy ? 250 : 10000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [session, zh]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [session?.revision]);
  async function act(action: string, params: Record<string, unknown> = {}) {
    if (waiting) return;
    wait(true);
    setError('');
    try {
      const next: AcpSnapshot = await acpCall({ action, id: current.current, ...params });
      if (!alive.current) {
        if (action === 'start') await acpCall({ action: 'close', id: next.id });
        return;
      }
      current.current = next.id;
      setSession((prev) => (prev && prev.revision > next.revision ? prev : next));
      if (action === 'prompt') {
        setInput('');
        setFile(undefined);
        setConsent(false);
      }
    } catch {
      setError(
        t(
          '操作失败，请检查 VPS 上的 ACP 服务、登录状态和工作区权限。',
          'Check the VPS adapter, sign-in and workspace access.',
        ),
      );
    } finally {
      wait(false);
    }
  }
  async function attach(f: File) {
    wait(true);
    setConsent(false);
    setFile(undefined);
    try {
      if (f.size > 48000) throw Error();
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer());
      if (text.includes('\0')) throw Error();
      setFile({ name: f.name, text });
      setError('');
    } catch {
      setError(
        t('请选择不超过 48 KB 的 UTF-8 文本文件。', 'Choose a UTF-8 text file up to 48 KB.'),
      );
    } finally {
      wait(false);
    }
  }
  const prompt =
    input +
    (file
      ? '\n\n' + t('本地文件副本', 'Local file copy') + ' · ' + file.name + '\n' + file.text
      : '');
  function save() {
    if (!preview) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([preview], { type: 'text/plain;charset=utf-8' }));
    a.download = 'xclaude-response.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    setPreview(undefined);
  }
  return (
    <dialog
      ref={dialog}
      className={styles.panel}
      aria-label="Remote ACP"
      onCancel={(e) => {
        e.preventDefault();
        if (!session?.busy) dismiss();
      }}
    >
      <header>
        <strong>Remote ACP · Claude Code</strong>
        <button onClick={dismiss}>{t('结束会话', 'End session')}</button>
      </header>
      {!session ? (
        <>
          <p>
            {t(
              '项目文件、工具和命令在订单 VPS 上运行。只有主动选择并确认发送的本地文本才会分享给远程会话。结束后清除当前界面的会话记录。',
              'Tools, commands and project files run on your VPS. Only selected and confirmed local text is shared. Ending the session clears this view.',
            )}
          </p>
          <button disabled={waiting} onClick={() => void act('start')}>
            {waiting ? t('正在连接…', 'Connecting…') : t('新建远程会话', 'Start remote session')}
          </button>
        </>
      ) : (
        <>
          <p>VPS · {session.project}</p>
          <div className={styles.log} role="log">
            {session.items.map((item, i) => (
              <article key={i}>
                <strong>
                  {
                    {
                      agent: 'Claude',
                      user: t('你', 'You'),
                      tool: t('工具', 'Tool'),
                      status: t('状态', 'Status'),
                    }[item.kind]
                  }
                </strong>
                <pre>{item.text}</pre>
                {item.kind === 'agent' && !session.busy && (
                  <button onClick={() => setPreview(item.text)}>
                    {t('预览并保存副本', 'Preview local copy')}
                  </button>
                )}
              </article>
            ))}
            <div ref={end} />
          </div>
          {session.questions.map((q) => (
            <section key={q.id}>
              <strong>{q.title}</strong>
              <pre>{q.detail}</pre>
              {q.choices.map((o) => (
                <button
                  key={o.id}
                  disabled={waiting}
                  onClick={() => void act('answer', { question: q.id, choice: o.id })}
                >
                  {o.label}
                </button>
              ))}
              <button
                disabled={waiting}
                onClick={() => void act('answer', { question: q.id, choice: null })}
              >
                {t('取消授权', 'Cancel permission')}
              </button>
            </section>
          ))}
          {preview !== undefined && (
            <section>
              <textarea
                aria-label={t('副本预览', 'Preview')}
                value={preview}
                onChange={(e) => setPreview(e.target.value)}
              />
              <button onClick={save}>{t('下载文本副本', 'Download text copy')}</button>
              <button onClick={() => setPreview(undefined)}>
                {t('关闭预览', 'Close preview')}
              </button>
            </section>
          )}
          {file && (
            <section>
              <strong>{file.name}</strong>
              <pre>{file.text}</pre>
              <label>
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                {t(
                  '同意将此文件内容发给 VPS 和模型提供方',
                  'Share this file with the VPS and model provider',
                )}
              </label>
              <button
                onClick={() => {
                  setFile(undefined);
                  setConsent(false);
                }}
              >
                {t('移除', 'Remove')}
              </button>
            </section>
          )}
          <textarea
            placeholder={t('给远程 Claude Code 发送消息', 'Message remote Claude Code')}
            aria-label={t('消息', 'Message')}
            disabled={waiting}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <footer>
            <label>
              {t('选择本地文本', 'Choose local text')}
              <input
                type="file"
                disabled={waiting || session.busy}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) void attach(f);
                }}
              />
            </label>
            {session.busy ? (
              <button disabled={waiting} onClick={() => void act('cancel')}>
                {t('停止生成', 'Stop')}
              </button>
            ) : (
              <button
                disabled={waiting || !input.trim() || (!!file && !consent) || prompt.length > 65536}
                onClick={() => void act('prompt', { text: prompt })}
              >
                {t('发送', 'Send')}
              </button>
            )}
          </footer>
          {prompt.length > 65536 && (
            <p role="alert">{t('消息过长，请缩短内容。', 'Shorten the message.')}</p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
