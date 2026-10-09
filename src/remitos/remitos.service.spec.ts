import { Test, TestingModule } from '@nestjs/testing';
import { RemitosService } from './remitos.service.js';

describe('RemitosService', () => {
  let service: RemitosService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [RemitosService],
    }).compile();

    service = module.get<RemitosService>(RemitosService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
