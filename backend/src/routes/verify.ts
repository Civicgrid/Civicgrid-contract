import { Router, Request, Response } from "express";
import { z } from "zod";
import {
  Keypair,
  SorobanRpc,
  TransactionBuilder,
  Networks,
} from "@stellar/stellar-sdk";
import { CivicIdClient } from "@civicgrid/shared/clients";
import { config } from "../config.js";

export const verifyRouter = Router();

// ─── Request / Response schemas ───────────────────────────────────────────────

const VerifyRequestSchema = z.object({
  /** Stellar public key of the user requesting KYC */
  address: z.string().regex(/^G[A-Z2-7]{55}$/, "Invalid Stellar address"),
  /** National ID or passport number — mock; never stored */
  documentId: z.string().min(6).max(30),
  /** Full legal name — mock; never stored */
  fullName: z.string().min(2).max(100),
});

type VerifyRequest = z.infer<typeof VerifyRequestSchema>;

interface VerifySuccessResponse {
  success: true;
  address: string;
  txHash: string;
  message: string;
}

interface VerifyErrorResponse {
  success: false;
  error: string;
}

type VerifyResponse = VerifySuccessResponse | VerifyErrorResponse;

// ─── Mock KYC validation logic ────────────────────────────────────────────────

/**
 * Simulates a KYC check against an external provider.
 * In production this would call a real identity verification API.
 * Returns false for obviously invalid document IDs (for demo purposes).
 */
function mockKycCheck(req: VerifyRequest): boolean {
  // Reject obviously fake IDs for demo realism
  if (req.documentId.toLowerCase().startsWith("fake")) return false;
  if (req.fullName.trim().split(" ").length < 2) return false;
  return true;
}

// ─── POST /api/verify ─────────────────────────────────────────────────────────

verifyRouter.post(
  "/",
  async (
    req: Request,
    res: Response<VerifyResponse>
  ): Promise<void> => {
    // 1. Validate request body
    const parsed = VerifyRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: parsed.error.issues.map((i) => i.message).join("; "),
      });
      return;
    }

    const body = parsed.data;

    // 2. Run mock KYC check
    if (!mockKycCheck(body)) {
      res.status(422).json({
        success: false,
        error: "KYC verification failed: document could not be validated.",
      });
      return;
    }

    // 3. Check if credential already issued (idempotency)
    const civicId = new CivicIdClient({
      contractId: config.civicIdAddress,
      rpcUrl: config.rpcUrl,
      networkPassphrase: config.networkPassphrase,
    });

    const alreadyVerified = await civicId.hasCredential({
      user: body.address,
      credentialType: "KYC_VERIFIED",
    });

    if (alreadyVerified) {
      res.json({
        success: true,
        address: body.address,
        txHash: "already-issued",
        message: "Credential already issued for this address.",
      });
      return;
    }

    // 4. Build, sign, and submit the issue_credential transaction
    const oracleKeypair = Keypair.fromSecret(config.oracleSecretKey);
    const txXdr = await civicId.buildIssueCredentialTx(
      { user: body.address, credentialType: "KYC_VERIFIED" },
      oracleKeypair.publicKey()
    );

    // Deserialize, sign, and submit
    const server = new SorobanRpc.Server(config.rpcUrl, { allowHttp: false });
    const tx = TransactionBuilder.fromXDR(txXdr, config.networkPassphrase);
    tx.sign(oracleKeypair);

    const sendResult = await server.sendTransaction(tx);
    if (sendResult.status === "ERROR") {
      res.status(500).json({
        success: false,
        error: `Transaction submission failed: ${JSON.stringify(sendResult.errorResult)}`,
      });
      return;
    }

    // 5. Poll for confirmation
    const txHash = sendResult.hash;
    let confirmed = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise((r) => setTimeout(r, 1500));
      const status = await server.getTransaction(txHash);
      if (status.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
        confirmed = true;
        break;
      }
      if (status.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
        res.status(500).json({
          success: false,
          error: "Transaction failed on-chain.",
        });
        return;
      }
    }

    if (!confirmed) {
      res.status(202).json({
        success: true,
        address: body.address,
        txHash,
        message: "Transaction submitted but not yet confirmed. Check txHash.",
      });
      return;
    }

    res.json({
      success: true,
      address: body.address,
      txHash,
      message: "KYC credential issued successfully.",
    });
  }
);

// ─── GET /api/verify/:address ─────────────────────────────────────────────────

verifyRouter.get(
  "/:address",
  async (
    req: Request<{ address: string }>,
    res: Response
  ): Promise<void> => {
    const { address } = req.params;
    if (!/^G[A-Z2-7]{55}$/.test(address)) {
      res.status(400).json({ success: false, error: "Invalid Stellar address" });
      return;
    }

    const civicId = new CivicIdClient({
      contractId: config.civicIdAddress,
      rpcUrl: config.rpcUrl,
      networkPassphrase: config.networkPassphrase,
    });

    const status = await civicId.getKycStatus(address);
    res.json({ success: true, ...status });
  }
);
