import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

vi.hoisted(() => {
  process.env.JWT_SECRET = 'test-jwt-secret';
  process.env.ADMIN_KEY = 'test-admin-key';
});

vi.mock('express-rate-limit', () => ({
  default: () => (req, res, next) => next(),
}));

vi.mock('bcryptjs', () => ({
  default: {
    hashSync: (pwd) => `hashed:${pwd}`,
    compareSync: (pwd, hash) => hash === `hashed:${pwd}`,
  },
  hashSync: (pwd) => `hashed:${pwd}`,
  compareSync: (pwd, hash) => hash === `hashed:${pwd}`,
}));

vi.mock('../../src/db/sqlite.js', () => ({
  initDatabase: vi.fn().mockResolvedValue(undefined),
  get: vi.fn(),
  all: vi.fn(),
  run: vi.fn(),
  save: vi.fn(),
  logAudit: vi.fn(),
}));

vi.mock('../../src/utils/logger.js', () => ({
  systemLog: { info: vi.fn(), error: vi.fn(), success: vi.fn(), warn: vi.fn(), section: vi.fn(), destaque: vi.fn() },
  createContextLogger: vi.fn(() => ({
    info: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    warn: vi.fn(),
    section: vi.fn(),
    destaque: vi.fn(),
  })),
}));

import { createApp } from '../../src/app.js';

function makeAdminToken() {
  return jwt.sign({ id: 99, username: 'adminuser', role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '15m' });
}

function makeUserToken() {
  return jwt.sign({ id: 2, username: 'regularuser', role: 'user' }, process.env.JWT_SECRET, { expiresIn: '15m' });
}

describe('Admin Routes', () => {
  let app;
  let sqlite;

  beforeAll(async () => {
    app = await createApp({ findFileAndGetSignedUrl: vi.fn() });
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    sqlite = await import('../../src/db/sqlite.js');
    sqlite.get.mockReset();
    sqlite.all.mockReset();
    sqlite.run.mockReset();
    sqlite.save.mockReset();
    sqlite.logAudit.mockReset();
    sqlite.get.mockReturnValue({ token_hash: 'active-session-hash' });
  });

  describe('GET /admin/users', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).get('/admin/users');
      expect(res.status).toBe(401);
    });

    it('retorna 403 para usuario nao-admin', async () => {
      const res = await request(app).get('/admin/users').set('Authorization', `Bearer ${makeUserToken()}`);
      expect(res.status).toBe(403);
    });

    it('retorna 200 com lista de usuarios para admin', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 2 });
      sqlite.all.mockReturnValue([
        { id: 1, username: 'admin', role: 'admin' },
        { id: 2, username: 'user1', role: 'user' },
      ]);
      const res = await request(app).get('/admin/users').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.users).toHaveLength(2);
      expect(res.body.message).toBe('Lista de usuários');
    });

    it('retorna todos os usuarios sem paginacao quando all=1', async () => {
      sqlite.all.mockReturnValue([
        { id: 1, username: 'admin', role: 'admin' },
        { id: 2, username: 'bob', role: 'user' },
        { id: 3, username: 'carla', role: 'user' },
      ]);
      const res = await request(app).get('/admin/users?all=1').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.users).toHaveLength(3);
      expect(res.body.total).toBe(3);
      expect(res.body.limit).toBe(3);
      const [sql] = sqlite.all.mock.calls[0];
      expect(sql).not.toContain('LIMIT ? OFFSET ?');
    });

    it('ignora cap de limit e page quando all=1', async () => {
      const users = Array.from({ length: 150 }, (_, i) => ({ id: i + 1, username: `user${i}`, role: 'user' }));
      sqlite.all.mockReturnValue(users);
      const res = await request(app)
        .get('/admin/users?all=1&limit=5&page=2')
        .set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.users).toHaveLength(150);
      expect(res.body.total).toBe(150);
      expect(res.body.page).toBe(1);
    });

    it('ordena alfabeticamente quando all=1', async () => {
      sqlite.all.mockReturnValue([{ id: 1, username: 'bob', role: 'user' }]);
      await request(app).get('/admin/users?all=1').set('Authorization', `Bearer ${makeAdminToken()}`);
      const [sql] = sqlite.all.mock.calls[0];
      expect(sql).toContain('ORDER BY u.username COLLATE NOCASE ASC');
      expect(sql).not.toContain('ORDER BY u.id ASC');
    });
  });

  describe('POST /admin/users', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).post('/admin/users').send({ username: 'newadmin', password: 'Abcd1234@xyz' });
      expect(res.status).toBe(401);
    });

    it('retorna 403 para usuario nao-admin', async () => {
      const res = await request(app)
        .post('/admin/users')
        .set('Authorization', `Bearer ${makeUserToken()}`)
        .send({ username: 'newadmin', password: 'Abcd1234@xyz' });
      expect(res.status).toBe(403);
    });

    it('retorna 400 quando username ausente', async () => {
      const res = await request(app)
        .post('/admin/users')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ password: 'Abcd1234@xyz' });
      expect(res.status).toBe(400);
    });

    it('retorna 400 quando password ausente', async () => {
      const res = await request(app)
        .post('/admin/users')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'newadmin' });
      expect(res.status).toBe(400);
    });

    it('retorna 409 quando username ja existe', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1 });
      const res = await request(app)
        .post('/admin/users')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'existing', password: 'Abcd1234@xyz' });
      expect(res.status).toBe(409);
    });

    it('retorna 201 na criacao bem-sucedida', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue(undefined);
      const res = await request(app)
        .post('/admin/users')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'newadmin', password: 'Abcd1234@xyz', role: 'admin' });
      expect(res.status).toBe(201);
      expect(res.body.message).toBe('Usuário criado com sucesso');
      expect(sqlite.run).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO users'),
        expect.arrayContaining(['newadmin']),
      );
    });
    it('retorna 400 para role invalida', async () => {
      const res = await request(app)
        .post('/admin/users')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'validuser', password: 'Abcd1234@xyz', role: 'superuser' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Perfil inválido');
    });

    it('retorna 400 para username invalido', async () => {
      const res = await request(app)
        .post('/admin/users')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'ab', password: 'Abcd1234@xyz' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Usuário inválido');
      expect(sqlite.run).not.toHaveBeenCalled();
    });

    it('retorna 400 para senha fraca', async () => {
      const res = await request(app)
        .post('/admin/users')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'validuser', password: 'fraca' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Senha deve ter no mínimo 12 caracteres');
      expect(sqlite.run).not.toHaveBeenCalled();
    });

    it('cria usuario com role padrao "user" quando role nao e informada', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue(undefined);
      const res = await request(app)
        .post('/admin/users')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'semrole', password: 'Abcd1234@xyz' });
      expect(res.status).toBe(201);
      expect(sqlite.run).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO users'), [
        'semrole',
        'hashed:Abcd1234@xyz',
        'user',
      ]);
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin_create_user',
          target: 'semrole',
          details: 'role=user, target_user=semrole',
        }),
      );
    });
  });

  describe('PATCH /admin/users/:id', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).patch('/admin/users/1').send({ username: 'updated' });
      expect(res.status).toBe(401);
    });

    it('retorna 403 para usuario nao-admin', async () => {
      const res = await request(app)
        .patch('/admin/users/1')
        .set('Authorization', `Bearer ${makeUserToken()}`)
        .send({ username: 'updated' });
      expect(res.status).toBe(403);
    });

    it('retorna 404 quando usuario nao encontrado', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue(undefined);
      const res = await request(app)
        .patch('/admin/users/999')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'updated' });
      expect(res.status).toBe(404);
    });

    it('retorna 200 na atualizacao bem-sucedida', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'oldname', role: 'user' });
      const res = await request(app)
        .patch('/admin/users/1')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'newname', role: 'admin' });
      expect(res.status).toBe(200);
      expect(sqlite.run).toHaveBeenCalled();
    });

    it('retorna 400 para role invalida', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'oldname', role: 'user' });
      const res = await request(app)
        .patch('/admin/users/1')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ role: 'superuser' });
      expect(res.status).toBe(400);
    });

    it('revoga sessoes ao trocar senha ou perfil', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'oldname', role: 'user' });
      const res = await request(app)
        .patch('/admin/users/1')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ role: 'admin' });
      expect(res.status).toBe(200);
      expect(sqlite.run).toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM refresh_tokens'),
        ['1'],
      );
    });

    it('nao revoga sessoes quando o perfil nao muda', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'oldname', role: 'user' });
      const res = await request(app)
        .patch('/admin/users/1')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'newname', role: 'user' });
      expect(res.status).toBe(200);
      expect(sqlite.run).not.toHaveBeenCalledWith(
        expect.stringContaining('DELETE FROM refresh_tokens'),
        expect.anything(),
      );
    });

    it('retorna 409 para username duplicado', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValueOnce({ id: 1, username: 'oldname', role: 'user' })
        .mockReturnValue({ id: 2 });
      const res = await request(app)
        .patch('/admin/users/1')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'outro' });
      expect(res.status).toBe(409);
    });

    it('retorna 403 ao tentar mudar o proprio perfil', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 99, username: 'adminuser', role: 'admin' });
      const res = await request(app)
        .patch('/admin/users/99')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ role: 'user' });
      expect(res.status).toBe(403);
    });

    it('retorna 400 para username invalido', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValue({ id: 1, username: 'oldname', role: 'user' });
      const res = await request(app)
        .patch('/admin/users/1')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'ab' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Usuário inválido');
      expect(sqlite.run).not.toHaveBeenCalled();
    });

    it('atualiza somente o username quando role e password nao sao informados', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValueOnce({ id: 1, username: 'oldname', role: 'user' })
        .mockReturnValue(undefined);
      const res = await request(app)
        .patch('/admin/users/1')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'newname' });
      expect(res.status).toBe(200);
      expect(sqlite.run).toHaveBeenCalledTimes(1);
      expect(sqlite.run).toHaveBeenCalledWith('UPDATE users SET username = ? WHERE id = ?', ['newname', '1']);
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'admin_update_user', details: 'fields=username, target_user=oldname' }),
      );
    });

    it('troca a senha, revoga sessoes e registra fields=password na auditoria', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValue({ id: 1, username: 'oldname', role: 'user' });
      const res = await request(app)
        .patch('/admin/users/1')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ password: 'NovaSenha123@' });
      expect(res.status).toBe(200);
      expect(sqlite.run).toHaveBeenCalledWith('UPDATE users SET password_hash = ? WHERE id = ?', [
        'hashed:NovaSenha123@',
        '1',
      ]);
      expect(sqlite.run).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM refresh_tokens'), ['1']);
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'admin_update_user', details: 'fields=password, target_user=oldname' }),
      );
    });

    it('retorna 400 para senha fraca sem atualizar o usuario', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValue({ id: 1, username: 'oldname', role: 'user' });
      const res = await request(app)
        .patch('/admin/users/1')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ password: 'fraca' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Senha deve ter no mínimo 12 caracteres');
      expect(sqlite.run).not.toHaveBeenCalled();
    });

    it('retorna 200 sem executar UPDATE quando nenhum campo e informado', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValue({ id: 1, username: 'oldname', role: 'user' });
      const res = await request(app).patch('/admin/users/1').set('Authorization', `Bearer ${makeAdminToken()}`).send({});
      expect(res.status).toBe(200);
      expect(res.body.message).toBe('Usuário atualizado com sucesso');
      expect(sqlite.run).not.toHaveBeenCalled();
      expect(sqlite.save).not.toHaveBeenCalled();
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'admin_update_user', details: 'fields=, target_user=oldname' }),
      );
    });

    it('retorna 409 quando o UPDATE esbarra na UNIQUE constraint de username', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValueOnce({ id: 1, username: 'oldname', role: 'user' })
        .mockReturnValue(undefined);
      sqlite.run.mockImplementation(() => {
        throw new Error('UNIQUE constraint failed: users.username');
      });
      const res = await request(app)
        .patch('/admin/users/1')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ username: 'newname' });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('usuário já existe');
    });

    it('propaga como 500 erro de banco que nao e UNIQUE constraint', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValue({ id: 1, username: 'oldname', role: 'admin' });
      sqlite.run.mockImplementation(() => {
        throw new Error('disk I/O error');
      });
      const res = await request(app)
        .patch('/admin/users/1')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ role: 'user' });
      expect(res.status).toBe(500);
      expect(res.body.error).not.toBe('usuário já existe');
    });
  });

  describe('DELETE /admin/users/:id', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).delete('/admin/users/1');
      expect(res.status).toBe(401);
    });

    it('retorna 403 para usuario nao-admin', async () => {
      const res = await request(app).delete('/admin/users/1').set('Authorization', `Bearer ${makeUserToken()}`);
      expect(res.status).toBe(403);
    });

    it('retorna 404 quando usuario nao encontrado', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue(undefined);
      const res = await request(app).delete('/admin/users/999').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(404);
    });

    it('retorna 403 ao tentar excluir o proprio usuario', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 99, username: 'adminuser', role: 'admin' });
      const res = await request(app).delete('/admin/users/99').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(403);
    });

    it('retorna 200 na exclusao bem-sucedida', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'todelete', role: 'user' });
      const res = await request(app).delete('/admin/users/1').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(sqlite.run).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM users'), ['1']);
    });
  });

  describe('GET /admin/audit', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).get('/admin/audit');
      expect(res.status).toBe(401);
    });

    it('retorna 403 para usuario nao-admin', async () => {
      const res = await request(app).get('/admin/audit').set('Authorization', `Bearer ${makeUserToken()}`);
      expect(res.status).toBe(403);
    });

    it('retorna 200 com logs de auditoria', async () => {
      sqlite.all.mockReturnValue([{ id: 1, action: 'login', username: 'user1', created_at: '2026-01-01' }]);
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 1 });
      const res = await request(app).get('/admin/audit').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.logs).toHaveLength(1);
      expect(res.body.total).toBe(1);
    });

    it('aplica limit e offset padrao', async () => {
      sqlite.all.mockReturnValue([]);
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 0 });
      const res = await request(app).get('/admin/audit').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.limit).toBe(50);
      expect(res.body.offset).toBe(0);
    });
  });

  describe('GET /admin/stats', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).get('/admin/stats');
      expect(res.status).toBe(401);
    });

    it('retorna 403 para usuario nao-admin', async () => {
      const res = await request(app).get('/admin/stats').set('Authorization', `Bearer ${makeUserToken()}`);
      expect(res.status).toBe(403);
    });

    it('retorna 200 com estatisticas', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValueOnce({ total: 5 })
        .mockReturnValueOnce({ total: 42 })
        .mockReturnValueOnce({ total: 2 })
        .mockReturnValueOnce({ total: 10 })
        .mockReturnValueOnce({ total: 0 })
        .mockReturnValueOnce({ total: 0 })
        .mockReturnValueOnce({ total: 0 })
        .mockReturnValueOnce({ avg_s: 1.5 });
      const res = await request(app).get('/admin/stats').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.users).toBe(5);
      expect(res.body.audit_logs).toBe(42);
      expect(res.body.searches_today).toBe(10);
      expect(res.body.active_users).toBe(2);
    });

    it('retorna avg_duration_s com valor correto', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 0 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ avg_s: 3.25 });
      const res = await request(app).get('/admin/stats').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.avg_duration_s).toBe(3.3);
    });

    it('calcula success_rate a partir das buscas ok sobre o total de 7 dias', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 0 })
        .mockReturnValueOnce({ total: 4 })
        .mockReturnValueOnce({ total: 3 })
        .mockReturnValueOnce({ avg_s: 1 });
      const res = await request(app).get('/admin/stats').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.body.success_rate).toBe(75);
    });

    it('conta buscas nao encontradas como sucesso quando nao ha interrompida=true', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 0 })
        .mockReturnValueOnce({ total: 2 })
        .mockReturnValueOnce({ total: 2 })
        .mockReturnValueOnce({ avg_s: 1 });
      const res = await request(app).get('/admin/stats').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.body.success_rate).toBe(100);
    });

    it('retorna success_rate zero quando nao houve buscas no periodo', async () => {
      sqlite.get
        .mockReturnValueOnce({ token_hash: 'active-session-hash' })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 1 })
        .mockReturnValueOnce({ total: 0 })
        .mockReturnValueOnce({ total: 0 })
        .mockReturnValueOnce({ total: 0 })
        .mockReturnValueOnce({ avg_s: null });
      const res = await request(app).get('/admin/stats').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.body.success_rate).toBe(0);
    });
  });

  describe('PATCH /admin/users/:id/block', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).patch('/admin/users/1/block');
      expect(res.status).toBe(401);
    });

    it('retorna 403 para usuario nao-admin', async () => {
      const res = await request(app).patch('/admin/users/1/block').set('Authorization', `Bearer ${makeUserToken()}`);
      expect(res.status).toBe(403);
    });

    it('retorna 404 quando usuario nao encontrado', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue(undefined);
      const res = await request(app).patch('/admin/users/999/block').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(404);
    });

    it('retorna 403 ao tentar bloquear o proprio usuario', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 99, username: 'adminuser', blocked: 0 });
      const res = await request(app).patch('/admin/users/99/block').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(403);
    });

    it('bloqueia usuario (blocked 0 -> 1)', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'testuser', blocked: 0 });
      const res = await request(app).patch('/admin/users/1/block').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.message).toContain('bloqueado');
      expect(sqlite.run).toHaveBeenCalledWith(expect.stringContaining('UPDATE users SET blocked'), [1, '1']);
    });

    it('desbloqueia usuario (blocked 1 -> 0)', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'testuser', blocked: 1 });
      const res = await request(app).patch('/admin/users/1/block').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.message).toContain('desbloqueado');
      expect(sqlite.run).toHaveBeenCalledWith(expect.stringContaining('UPDATE users SET blocked'), [0, '1']);
    });

    it('revoga tokens ao bloquear', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'testuser', blocked: 0 });
      await request(app).patch('/admin/users/1/block').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(sqlite.run).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM refresh_tokens WHERE user_id'), [
        '1',
      ]);
    });

    it('registra audit admin_block_user', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'testuser', blocked: 0 });
      await request(app).patch('/admin/users/1/block').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'admin_block_user', target: 'testuser', details: 'blocked=1, target_user=testuser' }),
      );
      const loggerMod = await import('../../src/utils/logger.js');
      const ctxLogger = loggerMod.createContextLogger.mock.results[0].value;
      expect(ctxLogger.info).toHaveBeenCalledWith(expect.stringContaining('bloqueou'));
    });

    it('registra audit admin_unblock_user', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'testuser', blocked: 1 });
      await request(app).patch('/admin/users/1/block').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'admin_unblock_user', target: 'testuser', details: 'blocked=0, target_user=testuser' }),
      );
    });
  });

  describe('POST /admin/users/:id/force-logout', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).post('/admin/users/1/force-logout');
      expect(res.status).toBe(401);
    });

    it('retorna 403 para usuario nao-admin', async () => {
      const res = await request(app)
        .post('/admin/users/1/force-logout')
        .set('Authorization', `Bearer ${makeUserToken()}`);
      expect(res.status).toBe(403);
    });

    it('retorna 404 quando usuario nao encontrado', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue(undefined);
      const res = await request(app)
        .post('/admin/users/999/force-logout')
        .set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(404);
    });

    it('deleta refresh_tokens do usuario', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'testuser' });
      const res = await request(app)
        .post('/admin/users/1/force-logout')
        .set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(sqlite.run).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM refresh_tokens WHERE user_id'), [
        '1',
      ]);
    });

    it('registra audit admin_force_logout', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'testuser' });
      await request(app).post('/admin/users/1/force-logout').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'admin_force_logout', target: 'testuser', details: 'target_user=testuser, sessions_revoked=all' }),
      );
      const loggerMod = await import('../../src/utils/logger.js');
      const ctxLogger = loggerMod.createContextLogger.mock.results[0].value;
      expect(ctxLogger.info).toHaveBeenCalledWith(expect.stringContaining('revogou todas as sessões'));
    });
  });

  describe('POST /admin/users/:id/reset-password', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).post('/admin/users/1/reset-password').send({ password: 'NovaSenha123@' });
      expect(res.status).toBe(401);
    });

    it('retorna 403 para usuario nao-admin', async () => {
      const res = await request(app)
        .post('/admin/users/1/reset-password')
        .set('Authorization', `Bearer ${makeUserToken()}`)
        .send({ password: 'NovaSenha123@' });
      expect(res.status).toBe(403);
    });

    it('retorna 404 quando usuario nao encontrado', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue(undefined);
      const res = await request(app)
        .post('/admin/users/999/reset-password')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ password: 'NovaSenha123@' });
      expect(res.status).toBe(404);
    });

    it('retorna 400 para senha fraca', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'testuser' });
      const res = await request(app)
        .post('/admin/users/1/reset-password')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ password: '123' });
      expect(res.status).toBe(400);
    });

    it('retorna 400 quando password ausente', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'testuser' });
      const res = await request(app)
        .post('/admin/users/1/reset-password')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({});
      expect(res.status).toBe(400);
    });

    it('atualiza senha do usuario', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'testuser' });
      const res = await request(app)
        .post('/admin/users/1/reset-password')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ password: 'NovaSenha123@' });
      expect(res.status).toBe(200);
      expect(sqlite.run).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE users SET password_hash'),
        expect.arrayContaining([expect.stringContaining('hashed:')]),
      );
    });

    it('revoga tokens do usuario no reset de senha', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'testuser' });
      await request(app)
        .post('/admin/users/1/reset-password')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ password: 'NovaSenha123@' });
      expect(sqlite.run).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM refresh_tokens WHERE user_id'), [
        '1',
      ]);
    });

    it('registra audit admin_reset_password', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ id: 1, username: 'testuser' });
      await request(app)
        .post('/admin/users/1/reset-password')
        .set('Authorization', `Bearer ${makeAdminToken()}`)
        .send({ password: 'NovaSenha123@' });
      expect(sqlite.logAudit).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'admin_reset_password', target: 'testuser', details: 'target_user=testuser, password_changed=true' }),
      );
    });
  });

  describe('GET /admin/users - status online', () => {
    it('retorna campo is_online para cada usuario', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 2 });
      sqlite.all.mockReturnValue([
        { id: 1, username: 'admin', role: 'admin', blocked: 0, last_login: '2026-01-01', is_online: 1 },
        { id: 2, username: 'user1', role: 'user', blocked: 0, last_login: null, is_online: 0 },
      ]);
      const res = await request(app).get('/admin/users').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.users[0].is_online).toBe(1);
      expect(res.body.users[1].is_online).toBe(0);
    });

    it('retorna campo blocked para cada usuario', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 2 });
      sqlite.all.mockReturnValue([
        { id: 1, username: 'admin', role: 'admin', blocked: 0, last_login: null, is_online: 0 },
        { id: 2, username: 'blocked_user', role: 'user', blocked: 1, last_login: null, is_online: 0 },
      ]);
      const res = await request(app).get('/admin/users').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.users[1].blocked).toBe(1);
    });

    it('retorna campo last_login para cada usuario', async () => {
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 1 });
      sqlite.all.mockReturnValue([
        { id: 1, username: 'admin', role: 'admin', blocked: 0, last_login: '2026-07-15 10:00:00', is_online: 1 },
      ]);
      const res = await request(app).get('/admin/users').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.users[0].last_login).toBe('2026-07-15 10:00:00');
    });
  });

  describe('GET /admin/audit - filtros', () => {
    it('filtra por username', async () => {
      sqlite.all.mockReturnValue([{ id: 1, action: 'login', username: 'user1', created_at: '2026-01-01' }]);
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 1 });
      const res = await request(app).get('/admin/audit?user=user1').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(sqlite.all).toHaveBeenCalledWith(
        expect.stringContaining('username = ?'),
        expect.arrayContaining(['user1']),
      );
    });

    it('filtra por action', async () => {
      sqlite.all.mockReturnValue([]);
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 0 });
      const res = await request(app)
        .get('/admin/audit?action=login')
        .set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(sqlite.all).toHaveBeenCalledWith(expect.stringContaining('action = ?'), expect.arrayContaining(['login']));
    });

    it('filtra por periodo (from/to)', async () => {
      sqlite.all.mockReturnValue([]);
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 0 });
      const res = await request(app)
        .get('/admin/audit?from=2026-01-01&to=2026-12-31')
        .set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(sqlite.all).toHaveBeenCalledWith(
        expect.stringContaining('date(created_at) >= ?'),
        expect.arrayContaining(['2026-01-01']),
      );
      expect(sqlite.all).toHaveBeenCalledWith(
        expect.stringContaining('date(created_at) <= ?'),
        expect.arrayContaining(['2026-12-31']),
      );
    });

    it('combina multiplos filtros', async () => {
      sqlite.all.mockReturnValue([]);
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 0 });
      const res = await request(app)
        .get('/admin/audit?user=user1&action=login&from=2026-01-01')
        .set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(sqlite.all).toHaveBeenCalledWith(
        expect.stringContaining('username = ?'),
        expect.arrayContaining(['user1', 'login', '2026-01-01']),
      );
    });

    it('retorna total correto com filtros', async () => {
      sqlite.all.mockReturnValue([{ id: 1, action: 'login', username: 'user1' }]);
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 5 });
      const res = await request(app).get('/admin/audit?user=user1').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(5);
    });

    it('filtra buscas pelo resultado quando action=search e resultado sao informados', async () => {
      sqlite.all.mockReturnValue([
        { id: 1, action: 'search', username: 'user1', details: 'encontrados=2, tempo=0.10s' },
      ]);
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 1 });
      const res = await request(app)
        .get('/admin/audit?action=search&resultado=encontrado')
        .set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
      const [sql, params] = sqlite.all.mock.calls[0];
      expect(sql).toContain('action = ?');
      expect(sql).toContain("THEN 'encontrado'");
      expect(params).toEqual(expect.arrayContaining(['search', 'encontrado']));
    });

    it('ignora o filtro de resultado quando a action nao e search', async () => {
      sqlite.all.mockReturnValue([]);
      sqlite.get.mockReturnValueOnce({ token_hash: 'active-session-hash' }).mockReturnValue({ total: 0 });
      const res = await request(app)
        .get('/admin/audit?action=login&resultado=encontrado')
        .set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      const [sql, params] = sqlite.all.mock.calls[0];
      expect(sql).not.toContain("THEN 'encontrado'");
      expect(params).not.toContain('encontrado');
    });
  });

  describe('GET /admin/audit/export', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).get('/admin/audit/export');
      expect(res.status).toBe(401);
    });

    it('retorna 403 para usuario nao-admin', async () => {
      const res = await request(app).get('/admin/audit/export').set('Authorization', `Bearer ${makeUserToken()}`);
      expect(res.status).toBe(403);
    });

    it('retorna Content-Type text/csv', async () => {
      sqlite.all.mockReturnValue([]);
      const res = await request(app).get('/admin/audit/export').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
    });

    it('neutraliza formulas no inicio dos campos', async () => {
      sqlite.all.mockReturnValue([
        { id: 1, user_id: 1, username: 'u', action: 'search', target: '=cmd', details: '=2+5', ip: '1.2.3.4', created_at: '2026-01-01' },
      ]);
      const res = await request(app).get('/admin/audit/export').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.text).toContain(`"'=cmd"`);
      expect(res.text).toContain(`"'=2+5"`);
      expect(res.text).not.toContain(',"=cmd"');
    });

    it('retorna CSV com cabecalho correto', async () => {
      sqlite.all.mockReturnValue([]);
      const res = await request(app).get('/admin/audit/export').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.text).toContain('id,user_id,username,action,target,details,ip,created_at');
    });

    it('respeita filtros', async () => {
      sqlite.all.mockReturnValue([]);
      await request(app).get('/admin/audit/export?user=user1').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(sqlite.all).toHaveBeenCalledWith(
        expect.stringContaining('username = ?'),
        expect.arrayContaining(['user1']),
      );
    });

    it('aplica filtro from no export com date()', async () => {
      sqlite.all.mockReturnValue([]);
      await request(app)
        .get('/admin/audit/export?from=2026-06-01')
        .set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(sqlite.all).toHaveBeenCalledWith(
        expect.stringContaining('date(created_at) >= ?'),
        expect.arrayContaining(['2026-06-01']),
      );
    });

    it('aplica filtro from e to no export com date()', async () => {
      sqlite.all.mockReturnValue([]);
      await request(app)
        .get('/admin/audit/export?from=2026-06-01&to=2026-06-30')
        .set('Authorization', `Bearer ${makeAdminToken()}`);
      const sql = sqlite.all.mock.calls[sqlite.all.mock.calls.length - 1][0];
      expect(sql).toContain('date(created_at) >= ?');
      expect(sql).toContain('date(created_at) <= ?');
    });

    it('limita a 10000 registros sem filtro', async () => {
      sqlite.all.mockReturnValue([]);
      await request(app).get('/admin/audit/export').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(sqlite.all).toHaveBeenCalledWith(expect.stringContaining('10000'), expect.any(Array));
    });

    it('aplica filtro to no export', async () => {
      sqlite.all.mockReturnValue([]);
      await request(app)
        .get('/admin/audit/export?to=2026-12-31')
        .set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(sqlite.all).toHaveBeenCalledWith(
        expect.stringContaining('date(created_at) <= ?'),
        expect.arrayContaining(['2026-12-31']),
      );
    });

    it('exporta campos nulos ou ausentes como celulas vazias', async () => {
      sqlite.all.mockReturnValue([
        { id: 1, user_id: null, username: 'u', action: 'login', target: null, ip: '1.2.3.4', created_at: '2026-01-01' },
      ]);
      const res = await request(app).get('/admin/audit/export').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.text).toContain('"1","","u","login","","","1.2.3.4","2026-01-01"');
      expect(res.text).not.toContain('null');
      expect(res.text).not.toContain('undefined');
    });
  });

  describe('GET /admin/stats/chart', () => {
    it('retorna 401 sem autenticacao', async () => {
      const res = await request(app).get('/admin/stats/chart');
      expect(res.status).toBe(401);
    });

    it('retorna 403 para usuario nao-admin', async () => {
      const res = await request(app).get('/admin/stats/chart').set('Authorization', `Bearer ${makeUserToken()}`);
      expect(res.status).toBe(403);
    });

    it('retorna 200 com array de 7 dias', async () => {
      sqlite.all.mockReturnValue([
        { day: '2026-07-10', total: 5 },
        { day: '2026-07-11', total: 3 },
      ]);
      const res = await request(app).get('/admin/stats/chart').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('retorna dados com day e total', async () => {
      sqlite.all.mockReturnValue([{ day: '2026-07-10', total: 5 }]);
      const res = await request(app).get('/admin/stats/chart').set('Authorization', `Bearer ${makeAdminToken()}`);
      expect(res.status).toBe(200);
      expect(res.body.data[0]).toHaveProperty('day');
      expect(res.body.data[0]).toHaveProperty('total');
    });
  });
});
