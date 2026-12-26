import { defineWorker } from "@/define";
import { createDelivery } from "../services/delivery";
import { settings } from "../settings";

export default defineWorker({ name: "delivery", intervalMs: settings.deliveryTickMs, run: createDelivery() });
