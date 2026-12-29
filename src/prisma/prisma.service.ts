import { Injectable, Logger } from '@nestjs/common';
import { db } from './db.js';

@Injectable()
export class PrismaService {
    private readonly logger = new Logger(PrismaService.name);
    private ready = false;
    private checkedAt = 0;
    private probe: Promise<boolean> | null = null;

    async checkConnection() {
        if (Date.now() - this.checkedAt < 3_000) return this.ready;
        if (this.probe) return this.probe;

        this.probe = db.orm.public.User.where({}).first()
            .then(() => {
                if (!this.ready) this.logger.log('PostgreSQL readiness probe succeeded');
                this.ready = true;
                return true;
            })
            .catch(() => {
                if (this.ready || this.checkedAt === 0) this.logger.warn('PostgreSQL readiness probe failed');
                this.ready = false;
                return false;
            })
            .finally(() => {
                this.checkedAt = Date.now();
                this.probe = null;
            });
        return this.probe;
    }

    get client() {
        return db;
    }

    async onModuleDestroy() {
        try {
            await db.close();
        } catch (error) {
            this.logger.warn(`PostgreSQL pool shutdown did not complete cleanly: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
}
