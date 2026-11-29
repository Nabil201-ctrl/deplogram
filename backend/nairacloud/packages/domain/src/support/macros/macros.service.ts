import { Injectable } from '@nestjs/common';
import { AppError } from '@nairacloud/common';
import { SupportMacroModel } from '@nairacloud/mongoose';

@Injectable()
export class SupportMacroService {
  async create(userId: string, dto: { name: string; body: string; category?: string }) {
    return SupportMacroModel.create({ ...dto, createdBy: userId });
  }

  async list(category?: string) {
    const where = category ? { category } : {};
    return SupportMacroModel.find(where).sort({ createdAt: -1 });
  }

  async get(id: string) {
    const macro = await SupportMacroModel.findById(id);
    if (!macro) throw new AppError('NOT_FOUND', 'Macro not found', 404);
    return macro;
  }

  async update(
    userId: string,
    id: string,
    dto: { name?: string; body?: string; category?: string },
  ) {
    const macro = await SupportMacroModel.findById(id);
    if (!macro) throw new AppError('NOT_FOUND', 'Macro not found', 404);
    if (macro.createdBy !== userId) throw new AppError('FORBIDDEN', 'Not your macro', 403);
    Object.assign(macro, dto);
    await macro.save();
    return macro;
  }

  async delete(userId: string, id: string) {
    const macro = await SupportMacroModel.findById(id);
    if (!macro) throw new AppError('NOT_FOUND', 'Macro not found', 404);
    if (macro.createdBy !== userId) throw new AppError('FORBIDDEN', 'Not your macro', 403);
    await macro.deleteOne();
    return { success: true };
  }
}
