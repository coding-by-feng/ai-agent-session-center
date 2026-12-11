/** Opens the built-in Agenda session on LIVE, starting it first when it is off. */
import { useNavigate } from 'react-router';
import Button from '@/components/ui/Button';
import { AskIcon } from '@/components/ui/icons';
import { useBuiltinSeat, useBuiltinSeatsOffered } from '@/hooks/useBuiltinSeat';
import { useSessionStore } from '@/stores/sessionStore';

export default function AskAgendaButton() {
  const offered = useBuiltinSeatsOffered();
  const { starting, open } = useBuiltinSeat('agenda');
  const navigate = useNavigate();
  if (!offered) return null;
  const go = async () => {
    const id = await open();
    if (!id) return;
    // Navigate first: the route change deselects.
    void navigate('/');
    setTimeout(() => useSessionStore.getState().selectSession(id), 0);
  };
  return (
    <Button disabled={starting} icon={<AskIcon />} title="Open the Agenda session" onClick={() => void go()}>
      {starting ? 'Starting…' : 'Ask Agenda'}
    </Button>
  );
}
