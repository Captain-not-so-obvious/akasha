import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { UserReviewSection } from '../../../src/components/ui/UserReviewSection';

describe('UserReviewSection Component', () => {
  it('não deve renderizar nada para plan_to_watch ou watching sem nota e sem resenha', () => {
    const { container: planContainer } = render(
      <UserReviewSection status="plan_to_watch" rating={null} notes={null} onEdit={vi.fn()} />
    );
    expect(planContainer.firstChild).toBeNull();

    const { container: watchingContainer } = render(
      <UserReviewSection status="watching" rating={null} notes="   " onEdit={vi.fn()} />
    );
    expect(watchingContainer.firstChild).toBeNull();
  });

  it('deve exibir nota, estrelas e resenha completa quando ambos existem', () => {
    const longReview =
      'Uma jornada visceral e surpreendente com ritmo impecável do início ao fim. Bob Odenkirk entrega uma atuação memorável e as coreografias de ação são secas e realistas.';

    render(
      <UserReviewSection
        status="completed"
        rating={4}
        notes={longReview}
        onEdit={vi.fn()}
      />
    );

    expect(screen.getByText('Sua Avaliação e Resenha')).toBeInTheDocument();
    expect(screen.getByText('4/5')).toBeInTheDocument();
    expect(screen.getByText(longReview)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Nenhuma resenha ainda/i })
    ).not.toBeInTheDocument();
  });

  it('deve exibir apenas a resenha quando houver notes sem nota atribuída', () => {
    render(
      <UserReviewSection
        status="watching"
        rating={null}
        notes="Comecei ontem e já me prendeu muito."
        onEdit={vi.fn()}
      />
    );

    expect(screen.getByText('Sua Resenha')).toBeInTheDocument();
    expect(screen.getByText('Comecei ontem e já me prendeu muito.')).toBeInTheDocument();
    expect(screen.queryByText(/\/5/)).not.toBeInTheDocument();
  });

  it('deve exibir nota e convite clicável acessível para TV/Mobile quando houver nota e notes for null ou espaços', () => {
    const onEdit = vi.fn();
    render(
      <UserReviewSection
        status="completed"
        rating={3}
        notes="   "
        onEdit={onEdit}
      />
    );

    expect(screen.getByText('Sua Avaliação')).toBeInTheDocument();
    expect(screen.getByText('3/5')).toBeInTheDocument();

    const ctaBtn = screen.getByRole('button', {
      name: /Nenhuma resenha ainda — Adicionar opinião/i,
    });
    expect(ctaBtn).toBeInTheDocument();
    expect(ctaBtn).toHaveAttribute('tabIndex', '0');
    expect(ctaBtn).toHaveClass('tv-focus-glow');

    fireEvent.click(ctaBtn);
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('deve exibir convite clicável quando status for completed mesmo sem nota ou resenha', () => {
    const onEdit = vi.fn();
    render(
      <UserReviewSection
        status="completed"
        rating={null}
        notes={null}
        onEdit={onEdit}
      />
    );

    const ctaBtn = screen.getByRole('button', {
      name: /Nenhuma resenha ainda — Adicionar opinião/i,
    });
    expect(ctaBtn).toBeInTheDocument();
    fireEvent.click(ctaBtn);
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('não deve renderizar botão CTA quando onEdit não for fornecido', () => {
    render(
      <UserReviewSection status="completed" rating={5} notes={null} />
    );

    expect(screen.getByText('Sua Avaliação')).toBeInTheDocument();
    expect(screen.getByText('5/5')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Nenhuma resenha ainda/i })
    ).not.toBeInTheDocument();
  });
});
