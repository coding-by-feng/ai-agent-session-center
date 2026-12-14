/** A task's text with its web addresses as links, the long ones shortened on screen. */
import { useMemo } from 'react';
import { splitLinks } from '@/lib/agendaBoard';
import styles from '@/styles/modules/Agenda.module.css';

export default function TaskText({ text }: { text: string }) {
  const parts = useMemo(() => splitLinks(text), [text]);
  return (
    <>
      {parts.map((part, i) => (part.href
        ? <a key={i} className={styles.link} href={part.href} target="_blank" rel="noopener noreferrer" title={part.href}>{part.text}</a>
        : part.text))}
    </>
  );
}
