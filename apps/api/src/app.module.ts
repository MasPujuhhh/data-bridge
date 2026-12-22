import { Module } from '@nestjs/common';
import { ControlPlaneController } from './control-plane/control-plane.controller.js';
import { ControlPlaneService } from './control-plane/control-plane.service.js';
import { CryptoService } from './security/crypto.service.js';
import { MetadataStore } from './store/metadata.store.js';

@Module({
  controllers: [ControlPlaneController],
  providers: [CryptoService, MetadataStore, ControlPlaneService],
})
export class AppModule {}
