import type { Advisor } from "../runner";
import { dataQuality } from "./dataQuality";
import { decisionAdvisor } from "./decisionAdvisor";
import { experimentCoach } from "./experimentCoach";
import { gateReadiness } from "./gateReadiness";

export const ADVISORS: Advisor[] = [dataQuality, experimentCoach, decisionAdvisor, gateReadiness];
