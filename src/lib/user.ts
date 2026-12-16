import { supabase } from "../supabaseClient";
import type { User } from "@supabase/supabase-js";
import { devError } from "./devLog";

export const getCurrentUser = async (): Promise<User | null> => {
  const { data, error } = await supabase.auth.getUser();

  if (error) {
    devError("Auth error:", error.message);
    return null;
  }

  return data.user;
};