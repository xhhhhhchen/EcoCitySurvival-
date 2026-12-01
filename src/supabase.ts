import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { GameState, Json, RoomSnapshot } from "./types";

type Database = {
  public: {
    Tables: Record<string, never>;
    Views: Record<string, never>;
    Functions: {
      join_room: {
        Args: {
          p_code: string;
          p_initial: Json;
          p_client_token: string;
          p_city: number;
        };
        Returns: RoomSnapshot;
      };
      get_room: {
        Args: { p_code: string; p_client_token: string };
        Returns: RoomSnapshot | null;
      };
      save_room: {
        Args: {
          p_code: string;
          p_client_token: string;
          p_expected_version: number;
          p_state: Json;
        };
        Returns: number | null;
      };
      get_room_version: {
        Args: { p_code: string; p_client_token: string };
        Returns: number;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};

let client: SupabaseClient<Database> | null = null;

export function getSupabaseClient(): SupabaseClient<Database> {
  if (client) return client;

  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  const key = import.meta.env.VITE_SUPABASE_KEY?.trim();

  if (!url || !key) {
    throw new Error("Set VITE_SUPABASE_URL and VITE_SUPABASE_KEY in .env.local to use rooms.");
  }

  client = createClient<Database>(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return client;
}

export function toJson(state: GameState): Json {
  return JSON.parse(JSON.stringify(state)) as Json;
}
