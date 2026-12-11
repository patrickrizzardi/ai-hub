import { useEffect, useState } from 'react';

export const useAltHeld = (): boolean => {
  const [altHeld, setAltHeld] = useState(false);
  useEffect(() => {
    const follow = (event: KeyboardEvent): void => setAltHeld(event.altKey);
    const release = (): void => setAltHeld(false);
    window.addEventListener('keydown', follow);
    window.addEventListener('keyup', follow);
    window.addEventListener('blur', release);
    return (): void => {
      window.removeEventListener('keydown', follow);
      window.removeEventListener('keyup', follow);
      window.removeEventListener('blur', release);
    };
  }, []);
  return altHeld;
};
