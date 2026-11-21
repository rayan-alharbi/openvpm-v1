import type {
  ServiceBillingType,
  ServiceChargeCalculationInput,
  ServiceChargeCalculationResult,
} from "./types";
import { round2 } from "./policy";

/**
 * Calculates service charge based on billing type:
 * - 'visit': Flat basePrice (+ transportFee / minFee if configured)
 * - 'herd': Flat basePrice (+ transportFee / minFee if configured)
 * - 'head': Per-animal charge (headCount ?? quantity ?? 1) * basePrice, respecting minFee & transportFee
 * - 'sample': Per-sample charge (sampleCount ?? quantity ?? 1) * basePrice, respecting minFee & transportFee
 */
export function calculateServiceCharge(
  input: ServiceChargeCalculationInput,
): ServiceChargeCalculationResult {
  const { billingType, basePrice } = input;
  const transportFee = input.transportFee ?? 0;
  const minFee = input.minFee ?? 0;

  let effectiveQuantity = 1;
  let subtotal = basePrice;
  let chargeBeforeFees = basePrice;

  switch (billingType) {
    case "visit":
    case "herd": {
      effectiveQuantity = input.quantity ?? 1;
      subtotal = round2(basePrice * effectiveQuantity);
      chargeBeforeFees = Math.max(subtotal, minFee);
      break;
    }
    case "head": {
      effectiveQuantity = input.headCount ?? input.quantity ?? 1;
      subtotal = round2(effectiveQuantity * basePrice);
      chargeBeforeFees = Math.max(subtotal, minFee);
      break;
    }
    case "sample": {
      effectiveQuantity = input.sampleCount ?? input.quantity ?? 1;
      subtotal = round2(effectiveQuantity * basePrice);
      chargeBeforeFees = Math.max(subtotal, minFee);
      break;
    }
    default: {
      const _exhaustive: never = billingType;
      throw new Error(`Unsupported billing type: ${_exhaustive}`);
    }
  }

  const minFeeApplied = minFee > subtotal;
  const total = round2(chargeBeforeFees + transportFee);

  return {
    billingType,
    basePrice,
    effectiveQuantity,
    subtotal,
    chargeBeforeFees,
    minFeeApplied,
    transportFee,
    total,
  };
}

export interface HerdWithSampleServiceInput {
  headServicePrice: number;
  headCount: number;
  sampleServicePrice: number;
  sampleCount: number;
  minFee?: number;
  transportFee?: number;
}

export interface HerdWithSampleServiceResult {
  headCharge: number;
  sampleCharge: number;
  headSubtotal: number;
  headCount: number;
  sampleCount: number;
  minFeeApplied: boolean;
  transportFee: number;
  total: number;
}

/**
 * Composite helper for livestock herd services with accompanying lab sample collection:
 * - Head charge = Math.max(headCount * headServicePrice, minFee ?? 0) + (transportFee ?? 0)
 * - Sample charge = sampleCount * sampleServicePrice
 * - Total = Head charge + Sample charge
 */
export function calculateHerdWithSampleService(
  input: HerdWithSampleServiceInput,
): HerdWithSampleServiceResult {
  const { headServicePrice, headCount, sampleServicePrice, sampleCount } = input;
  const minFee = input.minFee ?? 0;
  const transportFee = input.transportFee ?? 0;

  const headSubtotal = round2(headCount * headServicePrice);
  const headChargeBeforeFees = Math.max(headSubtotal, minFee);
  const minFeeApplied = minFee > headSubtotal;
  const headCharge = round2(headChargeBeforeFees + transportFee);

  const sampleCharge = round2(sampleCount * sampleServicePrice);
  const total = round2(headCharge + sampleCharge);

  return {
    headCharge,
    sampleCharge,
    headSubtotal,
    headCount,
    sampleCount,
    minFeeApplied,
    transportFee,
    total,
  };
}
