import { randomUUID } from "node:crypto";

import { PrismaAuditLogRepository, RecordAuditEvent } from "@verixa/audit";
import {
  DataSubjectResolver,
  InMemoryClassifiedModelRegistry,
  type DataSubjectManifest,
  type DataSubjectModelManifest,
} from "@verixa/compliance";
import type { PrismaClient } from "@verixa/database";
import { ComplianceCase, InMemoryComplianceCaseRepository } from "@verixa/governance";
import { Result } from "@verixa/shared-kernel";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestPrismaClient, databaseAvailability } from "./helpers/database.js";

const available = await databaseAvailability();

function requireModel(manifest: DataSubjectManifest, context: string, model: string) {
  const modelManifest = manifest.contexts
    .find((entry) => entry.context === context)
    ?.models.find((entry) => entry.model === model);
  if (modelManifest === undefined) {
    throw new Error(`Manifest is missing ${context}.${model}`);
  }
  return modelManifest;
}

function recordIds(model: DataSubjectModelManifest): string[] {
  return model.records.map((record) => record.id);
}

describe.skipIf(!available)("data-subject resolution across bounded contexts", () => {
  const prisma: PrismaClient = createTestPrismaClient();
  const subjectId = randomUUID();
  const otherSubjectId = randomUUID();
  const organizationId = randomUUID();
  const membershipId = randomUUID();
  const credentialId = randomUUID();
  const sessionId = randomUUID();
  const refreshTokenId = randomUUID();
  const verificationId = randomUUID();
  const now = new Date("2026-12-18T10:00:00.000Z");

  const complianceCases = new InMemoryComplianceCaseRepository();
  const auditRepository = new PrismaAuditLogRepository(prisma.auditLogEntry, (work) =>
    prisma.$transaction((tx) => work(tx.auditLogEntry)),
  );

  let manifest: DataSubjectManifest;

  beforeAll(async () => {
    await prisma.user.createMany({
      data: [
        {
          id: subjectId,
          email: `subject-${subjectId}@example.com`,
          displayName: "Subject One",
          status: "active",
          createdAt: now,
          updatedAt: now,
        },
        {
          id: otherSubjectId,
          email: `subject-${otherSubjectId}@example.com`,
          displayName: "Subject Two",
          status: "active",
          createdAt: now,
          updatedAt: now,
        },
      ],
    });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Resolution Test Org",
        slug: `resolution-${organizationId}`,
        ownerId: subjectId,
        status: "active",
        createdAt: now,
        updatedAt: now,
      },
    });
    await prisma.organizationMembership.create({
      data: {
        id: membershipId,
        userId: subjectId,
        organizationId,
        status: "active",
        joinedAt: now,
      },
    });
    await prisma.credential.create({
      data: {
        id: credentialId,
        userId: subjectId,
        passwordHash: "argon2id$subject-hash",
        failedAttempts: 0,
        passwordHistory: [],
        createdAt: now,
        updatedAt: now,
      },
    });
    await prisma.session.create({
      data: {
        id: sessionId,
        userId: subjectId,
        createdAt: now,
        lastSeenAt: now,
        expiresAt: new Date("2026-12-19T10:00:00.000Z"),
        ipAddress: "203.0.113.10",
        userAgent: "Verixa integration test",
      },
    });
    await prisma.refreshToken.create({
      data: {
        id: refreshTokenId,
        sessionId,
        tokenHash: `refresh-${refreshTokenId}`,
        createdAt: now,
        expiresAt: new Date("2026-12-19T10:00:00.000Z"),
      },
    });
    await prisma.verificationRequest.create({
      data: {
        id: verificationId,
        subjectUserId: subjectId,
        organizationId,
        type: "identity_document",
        status: "submitted",
        createdAt: now,
        updatedAt: now,
      },
    });

    const openedCase = ComplianceCase.open({
      organizationId,
      workflowType: "data-subject-request",
      title: "Subject access request",
      actorId: subjectId,
      now,
    });
    if (Result.isErr(openedCase)) throw new Error("Could not open the compliance case fixture");
    const savedCase = await complianceCases.save(openedCase.value);
    if (Result.isErr(savedCase)) throw new Error("Could not save the compliance case fixture");

    const recorder = new RecordAuditEvent(auditRepository);
    const auditFixtures = [
      { action: "user.login_succeeded" as const, subjectId },
      { action: "user.profile_updated" as const, subjectId },
      { action: "user.login_succeeded" as const, subjectId: otherSubjectId },
    ];
    for (const fixture of auditFixtures) {
      const entry = await recorder.execute({
        action: fixture.action,
        actorId: fixture.subjectId,
        subjectId: fixture.subjectId,
        metadata: { source: "integration" },
        occurredAt: now,
      });
      if (entry === undefined) throw new Error("Could not append the audit fixture");
    }

    const registry = new InMemoryClassifiedModelRegistry();
    registry.register({
      context: "identity",
      model: "User",
      fields: [
        { name: "email", classification: "restricted" },
        { name: "displayName", classification: "sensitive" },
        { name: "status", classification: "internal" },
      ],
      readBySubjectId: async (id) => {
        const user = await prisma.user.findUnique({ where: { id } });
        return user === null
          ? []
          : [
              {
                id: user.id,
                fields: {
                  email: user.email,
                  displayName: user.displayName,
                  status: user.status,
                },
              },
            ];
      },
    });
    registry.register({
      context: "identity",
      model: "OrganizationMembership",
      fields: [
        { name: "organizationId", classification: "internal" },
        { name: "status", classification: "internal" },
      ],
      readBySubjectId: async (id) => {
        const memberships = await prisma.organizationMembership.findMany({
          where: { userId: id },
          orderBy: { joinedAt: "asc" },
        });
        return memberships.map((membership) => ({
          id: membership.id,
          fields: {
            organizationId: membership.organizationId,
            status: membership.status,
          },
        }));
      },
    });
    registry.register({
      context: "credentials",
      model: "Credential",
      fields: [
        { name: "passwordHash", classification: "restricted" },
        { name: "failedAttempts", classification: "internal" },
      ],
      readBySubjectId: async (id) => {
        const credential = await prisma.credential.findUnique({ where: { userId: id } });
        return credential === null
          ? []
          : [
              {
                id: credential.id,
                fields: {
                  passwordHash: credential.passwordHash,
                  failedAttempts: credential.failedAttempts,
                },
              },
            ];
      },
    });
    registry.register({
      context: "sessions",
      model: "Session",
      fields: [{ name: "expiresAt", classification: "sensitive" }],
      readBySubjectId: async (id) => {
        const sessions = await prisma.session.findMany({
          where: { userId: id },
          orderBy: { createdAt: "asc" },
        });
        return sessions.map((session) => ({
          id: session.id,
          fields: { expiresAt: session.expiresAt.toISOString() },
        }));
      },
    });
    registry.register({
      context: "sessions",
      model: "RefreshToken",
      fields: [{ name: "tokenHash", classification: "restricted" }],
      readBySubjectId: async (id) => {
        const tokens = await prisma.refreshToken.findMany({
          where: { session: { userId: id } },
          orderBy: { createdAt: "asc" },
        });
        return tokens.map((token) => ({
          id: token.id,
          fields: { tokenHash: token.tokenHash },
        }));
      },
    });
    registry.register({
      context: "verification",
      model: "VerificationRequest",
      fields: [
        { name: "type", classification: "sensitive" },
        { name: "status", classification: "internal" },
      ],
      readBySubjectId: async (id) => {
        const requests = await prisma.verificationRequest.findMany({
          where: { subjectUserId: id },
          orderBy: { createdAt: "asc" },
        });
        return requests.map((request) => ({
          id: request.id,
          fields: { type: request.type, status: request.status },
        }));
      },
    });
    registry.register({
      context: "governance",
      model: "ComplianceCase",
      fields: [
        { name: "workflowType", classification: "internal" },
        { name: "title", classification: "restricted" },
        { name: "state", classification: "internal" },
      ],
      readBySubjectId: async (id) => {
        const cases = await complianceCases.list(organizationId, {});
        return cases
          .filter((complianceCase) => complianceCase.history.some((entry) => entry.actorId === id))
          .map((complianceCase) => ({
            id: complianceCase.id,
            fields: {
              workflowType: complianceCase.workflowType,
              title: complianceCase.title,
              state: complianceCase.state,
            },
          }));
      },
    });
    registry.register({
      context: "audit",
      model: "AuditLogEntry",
      fields: [
        { name: "action", classification: "internal" },
        { name: "actorId", classification: "restricted" },
        { name: "occurredAt", classification: "internal" },
      ],
      readBySubjectId: async (id) => {
        const entries = await auditRepository.findWithFilters({
          filters: { subjectId: id },
          fromSequence: 1,
          limit: 100,
        });
        return entries.map((entry) => ({
          id: entry.id,
          fields: {
            action: entry.action,
            actorId: entry.actorId,
            occurredAt: entry.occurredAt.toISOString(),
          },
        }));
      },
    });

    manifest = await new DataSubjectResolver(registry).resolve(subjectId);
  }, 60_000);

  afterAll(async () => {
    await prisma.refreshToken.deleteMany({ where: { id: refreshTokenId } });
    await prisma.session.deleteMany({ where: { id: sessionId } });
    await prisma.verificationRequest.deleteMany({ where: { id: verificationId } });
    await prisma.credential.deleteMany({ where: { id: credentialId } });
    await prisma.organizationMembership.deleteMany({ where: { id: membershipId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.auditLogEntry.deleteMany({
      where: { subjectId: { in: [subjectId, otherSubjectId] } },
    });
    await prisma.user.deleteMany({ where: { id: { in: [subjectId, otherSubjectId] } } });
    await prisma.$disconnect();
  }, 60_000);

  it("returns a complete manifest from every registered bounded context", () => {
    expect(manifest.subjectId).toBe(subjectId);
    expect(manifest.contexts.map((context) => context.context)).toEqual([
      "audit",
      "credentials",
      "governance",
      "identity",
      "sessions",
      "verification",
    ]);

    expect(recordIds(requireModel(manifest, "identity", "User"))).toEqual([subjectId]);
    expect(recordIds(requireModel(manifest, "identity", "OrganizationMembership"))).toEqual([
      membershipId,
    ]);
    expect(recordIds(requireModel(manifest, "credentials", "Credential"))).toEqual([credentialId]);
    expect(recordIds(requireModel(manifest, "sessions", "Session"))).toEqual([sessionId]);
    expect(recordIds(requireModel(manifest, "sessions", "RefreshToken"))).toEqual([refreshTokenId]);
    expect(recordIds(requireModel(manifest, "verification", "VerificationRequest"))).toEqual([
      verificationId,
    ]);
    const governanceCases = requireModel(manifest, "governance", "ComplianceCase");
    expect(governanceCases.records).toHaveLength(1);
    expect(governanceCases.records[0]?.fields["title"]).toBe("Subject access request");

    const auditEntries = requireModel(manifest, "audit", "AuditLogEntry");
    expect(auditEntries.records).toHaveLength(2);
    expect(auditEntries.records.map((record) => record.fields["action"])).toEqual([
      "user.login_succeeded",
      "user.profile_updated",
    ]);

    expect(JSON.stringify(manifest)).not.toContain(`subject-${otherSubjectId}@example.com`);
    expect(JSON.stringify(manifest)).not.toContain(otherSubjectId);
  });

  it("does not write while resolving and returns an immutable snapshot", async () => {
    const countsBefore = {
      users: await prisma.user.count(),
      credentials: await prisma.credential.count(),
      sessions: await prisma.session.count(),
      refreshTokens: await prisma.refreshToken.count(),
      verificationRequests: await prisma.verificationRequest.count(),
      auditEntries: await prisma.auditLogEntry.count(),
    };

    const registry = new InMemoryClassifiedModelRegistry();
    registry.register({
      context: "identity",
      model: "User",
      fields: [{ name: "email", classification: "restricted" }],
      readBySubjectId: async (id) => {
        const user = await prisma.user.findUnique({ where: { id } });
        return user === null ? [] : [{ id: user.id, fields: { email: user.email } }];
      },
    });
    const secondManifest = await new DataSubjectResolver(registry).resolve(subjectId);

    expect(secondManifest.contexts[0]?.models[0]?.records[0]?.fields["email"]).toBe(
      `subject-${subjectId}@example.com`,
    );
    expect(Object.isFrozen(secondManifest)).toBe(true);
    expect(Object.isFrozen(secondManifest.contexts[0]?.models[0]?.records[0]?.fields)).toBe(true);
    await expect(prisma.user.count()).resolves.toBe(countsBefore.users);
    await expect(prisma.credential.count()).resolves.toBe(countsBefore.credentials);
    await expect(prisma.session.count()).resolves.toBe(countsBefore.sessions);
    await expect(prisma.refreshToken.count()).resolves.toBe(countsBefore.refreshTokens);
    await expect(prisma.verificationRequest.count()).resolves.toBe(
      countsBefore.verificationRequests,
    );
    await expect(prisma.auditLogEntry.count()).resolves.toBe(countsBefore.auditEntries);
  });
});
