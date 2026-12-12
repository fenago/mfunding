import supabase from "../supabase";
import { mustWrite } from "@/supabase/writes";

// Referral partner program — two paths: working-capital partners (MCA side) and
// lending partners (term / LOC / equipment / SBA). The signup path is recorded as a
// "[path: …]" prefix in notes (no schema column). reward_per_funded is legacy ($100 default).

export type PartnerType =
  | "merchant_services" | "trucking" | "insurance_agent" | "distributor_vendor" | "equipment_vendor" | "isobroker"
  | "cpa" | "bookkeeper" | "business_broker" | "franchise_consultant" | "banker" | "real_estate_agent"
  | "attorney" | "other";

/** Which side of the partner program a type usually refers into (public form grouping only). */
export type PartnerPath = "working_capital" | "lending" | "both";

export interface ReferralPartner {
  id: string;
  name: string;
  company: string | null;
  partner_type: PartnerType;
  email: string | null;
  phone: string | null;
  referral_count: number;
  funded_count: number;
  total_paid: number;
  reward_per_funded: number;
  status: "active" | "inactive";
  notes: string | null;
}

export type ReferralPartnerInput = Omit<ReferralPartner, "id">;

export const PARTNER_TYPES: { value: PartnerType; label: string; path: PartnerPath }[] = [
  { value: "merchant_services", label: "Merchant services / card processing agent", path: "working_capital" },
  { value: "trucking", label: "Trucking dispatcher / freight factoring", path: "working_capital" },
  { value: "insurance_agent", label: "Insurance agent (commercial truck / business)", path: "working_capital" },
  { value: "distributor_vendor", label: "Distributor / supplier", path: "working_capital" },
  { value: "equipment_vendor", label: "Equipment seller / vendor", path: "working_capital" },
  { value: "isobroker", label: "Broker / ISO", path: "working_capital" },
  { value: "cpa", label: "CPA / Accountant", path: "lending" },
  { value: "bookkeeper", label: "Bookkeeper", path: "lending" },
  { value: "business_broker", label: "Business broker", path: "lending" },
  { value: "franchise_consultant", label: "Franchise consultant / franchise sales", path: "lending" },
  { value: "banker", label: "Bank / credit union loan officer", path: "lending" },
  { value: "real_estate_agent", label: "Real estate agent (commercial)", path: "lending" },
  { value: "attorney", label: "Attorney", path: "both" },
  { value: "other", label: "Other", path: "both" },
];

export async function listReferralPartners(): Promise<ReferralPartner[]> {
  const { data, error } = await supabase.from("referral_partners").select("*").order("name");
  if (error) throw error;
  return (data || []) as ReferralPartner[];
}

export async function saveReferralPartner(id: string | null, input: Partial<ReferralPartnerInput>): Promise<ReferralPartner> {
  if (id) {
    const rows = await mustWrite<ReferralPartner>("update referral partner", supabase.from("referral_partners").update(input).eq("id", id));
    return rows[0];
  }
  const rows = await mustWrite<ReferralPartner>("create referral partner", supabase.from("referral_partners").insert(input));
  return rows[0];
}

export async function deleteReferralPartner(id: string): Promise<void> {
  await mustWrite("delete referral partner", supabase.from("referral_partners").delete().eq("id", id));
}
