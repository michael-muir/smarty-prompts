// Whether voice chat is on here (#36): the shell has a mic and speakers, and the gateway answers for voice. The
// languages come with the answer. Undefined while unknown or off, so nothing voice-related shows.
import { useEffect, useState } from "react";
import type { VoiceLanguage } from "../../../client/src/gateway-client.ts";
import { call } from "../gateway.ts";
import { platform } from "../platform.ts";

export function useVoice(): readonly VoiceLanguage[] | undefined {
  const [languages, setLanguages] = useState<readonly VoiceLanguage[]>();
  useEffect(() => {
    if (!platform().audio) return;
    let live = true;
    call("voiceLanguages").then(
      (list) => live && Array.isArray(list) && setLanguages(list),
      // A gateway without voice: the voice UI stays hidden.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return languages;
}
