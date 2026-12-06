import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth.service';

@Component({
  imports: [FormsModule],
  template: `
    <header><h1 class="text-3xl font-black">Hogares</h1></header>
    <section class="finance-card mt-6 max-w-xl">
      <h2 class="text-xl font-bold">Seleccionar hogar</h2>
      @for (household of auth.households(); track household.id) {
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 py-3 dark:border-slate-700">
          <span>{{ household.name }}{{ household.id === auth.activeHousehold()?.id ? ' · Activo' : '' }}</span>
          @if (household.id !== auth.activeHousehold()?.id) { <button class="underline" [disabled]="busy()" (click)="select(household.id)">Seleccionar</button> }
        </div>
      }
      @if (success()) { <p class="notice-success" role="status">{{ success() }}</p> }
      @if (error()) { <p class="notice-error" role="alert">{{ error() }}</p> }
    </section>
    @if (auth.activeHousehold(); as household) {
      @if (household.role === 'owner') {
        <section class="finance-card mt-6 max-w-xl border-red-300 dark:border-red-800">
          <h2 class="text-xl font-bold text-red-700 dark:text-red-300">Zona de peligro</h2>
          <p class="mt-2 text-sm">Eliminar {{ household.name }} y todos sus datos de forma definitiva.</p>
          <button class="mt-4 underline text-red-700 dark:text-red-300" (click)="open()">Eliminar hogar</button>
        </section>
      }
    }
    @if (confirming(); as household) {
      <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" (click)="close()" (keydown.escape)="close()">
        <section role="dialog" aria-modal="true" aria-labelledby="delete-title" class="finance-card w-full max-w-lg" (click)="$event.stopPropagation()">
          <h2 id="delete-title" class="text-xl font-bold">Eliminar hogar</h2>
          <p class="mt-3">Esta acción es irreversible. Se eliminarán definitivamente {{ household.name }}, sus movimientos, cuentas y demás datos financieros para todos sus miembros.</p>
          <label class="mt-4 block">Escribí exactamente <strong>{{ household.name }}</strong> para confirmar
            <input class="form-input" [(ngModel)]="confirmation" autocomplete="off" [disabled]="busy()" autofocus>
          </label>
          @if (error()) { <p class="notice-error" role="alert">{{ error() }}</p> }
          <div class="mt-4 flex flex-wrap gap-3">
            <button class="btn-primary bg-red-700" [disabled]="busy() || confirmation !== household.name" (click)="remove()">{{ busy() ? 'Eliminando…' : 'Eliminar definitivamente' }}</button>
            <button [disabled]="busy()" (click)="close()">Cancelar</button>
          </div>
        </section>
      </div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HouseholdsPageComponent {
  readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly busy = signal(false);
  readonly error = signal('');
  readonly success = signal('');
  readonly confirming = signal<{ id: string; name: string } | null>(null);
  confirmation = '';

  constructor() {
    effect(() => {
      const id = this.auth.activeHousehold()?.id;
      if (this.confirming() && this.confirming()?.id !== id && !this.busy()) this.close();
    });
  }
  open(): void {
    const household = this.auth.activeHousehold();
    if (!household || household.role !== 'owner') return;
    this.error.set(''); this.success.set(''); this.confirmation = '';
    this.confirming.set({ id: household.id, name: household.name });
  }
  close(): void { if (!this.busy()) { this.confirming.set(null); this.confirmation = ''; } }
  async select(id: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true); this.error.set('');
    try { await this.auth.selectHousehold(id); }
    catch { this.error.set('No se pudo seleccionar el hogar.'); }
    finally { this.busy.set(false); }
  }
  async remove(): Promise<void> {
    const household = this.confirming();
    if (!household || this.confirmation !== household.name || this.busy()) return;
    this.busy.set(true); this.error.set('');
    try {
      await this.auth.deleteHousehold(household.id, this.confirmation);
      this.confirming.set(null); this.confirmation = '';
      if (this.auth.households().length === 0) await this.router.navigate(['/onboarding'], { queryParams: { deleted: '1' } });
      else this.success.set('Hogar eliminado. Seleccioná otro hogar.');
    } catch { this.error.set('No se pudo eliminar el hogar. Revisá tu conexión y tus permisos.'); }
    finally { this.busy.set(false); }
  }
}
