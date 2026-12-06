/**
 * UserService — manage dashboard login users within a tenant (admin-created; this is the
 * "add a teammate" flow, not open self-signup — an infra control plane shouldn't let anyone
 * register). Passwords are scrypt-hashed; the hash is never returned. A user's role can't exceed
 * the creator's, and you can't delete yourself or anyone who outranks you.
 */
import {
  type AuthPrincipal,
  type Role,
  type User,
  type UserRepository,
  ForbiddenError,
  InvalidRequestError,
  NotFoundError,
  roleAllows,
  systemClock,
  type Clock,
} from '@promptshield/core';
import { hashPassword } from '../utils/auth';
import { newId } from '../utils/id';

export interface CreateUserInput {
  email: string;
  password: string;
  name?: string;
  role?: Role;
}

export type SafeUser = Omit<User, 'passwordHash'>;

export class UserService {
  constructor(
    private readonly users: UserRepository,
    private readonly clock: Clock = systemClock,
  ) {}

  async create(principal: AuthPrincipal, input: CreateUserInput): Promise<SafeUser> {
    const email = input.email.trim().toLowerCase();
    if (!email.includes('@')) throw new InvalidRequestError('a valid email is required');
    if (input.password.length < 6)
      throw new InvalidRequestError('password must be at least 6 characters');
    if (await this.users.findByEmail(email))
      throw new InvalidRequestError(`a user with email '${email}' already exists`);

    const requested = input.role ?? 'member';
    // Cap the new user's role at the creator's — never let them mint someone more privileged.
    const role: Role = roleAllows(principal.role, requested) ? requested : principal.role;

    const user: User = {
      id: newId('user'),
      organizationId: principal.organizationId,
      projectId: principal.projectId, // inherit the creator's project
      email,
      name: input.name?.trim() || email.split('@')[0]!,
      role,
      passwordHash: await hashPassword(input.password),
      createdAt: this.clock.now(),
    };
    await this.users.insert(user);
    return mask(user);
  }

  async list(organizationId: string): Promise<SafeUser[]> {
    return (await this.users.listByOrganization(organizationId)).map(mask);
  }

  async remove(principal: AuthPrincipal, id: string): Promise<void> {
    if (id === principal.userId)
      throw new InvalidRequestError('you cannot delete your own account');
    const existing = await this.users.findById(id);
    if (!existing || existing.organizationId !== principal.organizationId) {
      throw new NotFoundError(`user '${id}' not found`);
    }
    // Same cap as create: an admin can't remove the owner.
    if (!roleAllows(principal.role, existing.role)) {
      throw new ForbiddenError(
        `a ${principal.role} cannot remove a user with the '${existing.role}' role`,
      );
    }
    await this.users.delete(id);
  }
}

function mask(user: User): SafeUser {
  const { passwordHash: _pw, ...rest } = user;
  return rest;
}
