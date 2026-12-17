import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MediaDetailsModal } from '../../../src/components/ui/MediaDetailsModal';
import type { MediaDetails } from '../../../src/types/media';
import type { LibraryItem } from '../../../src/types/wishlist';
import * as apiModule from '../../../src/lib/api';

vi.mock('../../../src/lib/api', () => ({
  apiFetch: vi.fn(),
}));

describe('MediaDetailsModal Component', () => {
  const mockMedia: MediaDetails = {
    id: 550,
    title: 'Fight Club',
    overview: 'Um homem insatisfeito forma um clube de lutas clandestino.',
    posterUrl: '/poster.jpg',
    backdropUrl: '/backdrop.jpg',
    releaseDate: '1999-10-15',
    mediaType: 'movie',
    voteAverage: 8.4,
    watchProviders: {
      link: 'https://www.themoviedb.org/movie/550-fight-club/watch?locale=BR',
      flatrate: [
        {
          id: 8,
          name: 'Netflix',
          logoUrl: 'https://image.tmdb.org/t/p/w185/netflix.png',
        },
        {
          id: 119,
          name: 'Amazon Prime Video',
          logoUrl: 'https://image.tmdb.org/t/p/w185/prime.png',
        },
      ],
      rent: [],
      buy: [],
    },
  };

  const mockLibraryItem: LibraryItem = {
    id: 1,
    userId: 'user-123',
    tmdbId: 550,
    mediaType: 'movie',
    status: 'watching',
    userRating: null,
    notes: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    media: mockMedia,
  };

  const mockOnClose = vi.fn();
  const mockOnAdd = vi.fn();
  const mockOnRemove = vi.fn();
  const mockOnStatusChange = vi.fn();
  const mockOnEdit = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('não deve renderizar nada se isOpen for false', () => {
    const { container } = render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={false}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it('deve renderizar botão "Adicionar à Biblioteca" quando não está na biblioteca e chamar onAdd com status plan_to_watch', () => {
    render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
        isInLibrary={false}
      />
    );

    const addButton = screen.getByRole('button', { name: /Adicionar à Biblioteca/i });
    expect(addButton).toBeInTheDocument();
    expect(addButton).toHaveAttribute('tabIndex', '0');
    
    fireEvent.click(addButton);
    expect(mockOnAdd).toHaveBeenCalledWith(mockMedia, 'plan_to_watch');
  });

  it('ao clicar em "Quero Ver", coloca o botão em espera com loader e transiciona para "Já está na sua Biblioteca"', async () => {
    let resolveAdd: () => void = () => {};
    const pendingPromise = new Promise<void>((resolve) => {
      resolveAdd = resolve;
    });
    const onAdd = vi.fn().mockImplementation(() => pendingPromise);

    render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={onAdd}
        isInLibrary={false}
      />
    );

    const queroVerBtn = screen.getByRole('button', { name: /Adicionar à Biblioteca/i });
    fireEvent.click(queroVerBtn);

    // Estado de espera (loader ativo)
    expect(screen.getByText(/adicionando\.\.\./i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /adicionando\.\.\./i })).toBeDisabled();

    // Resolve a promise simulando resposta da API
    resolveAdd();

    await waitFor(() => {
      expect(screen.getByText('Já está na sua Biblioteca')).toBeInTheDocument();
    });
  });

  it('ao clicar em "Começar a Assistir", coloca o botão em espera com loader e transiciona para "Já está na sua Biblioteca"', async () => {
    let resolveAdd: () => void = () => {};
    const pendingPromise = new Promise<void>((resolve) => {
      resolveAdd = resolve;
    });
    const onAdd = vi.fn().mockImplementation(() => pendingPromise);

    render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={onAdd}
        isInLibrary={false}
      />
    );

    const assistirBtn = screen.getByRole('button', { name: /começar a assistir/i });
    fireEvent.click(assistirBtn);

    // Estado de espera (loader ativo)
    expect(screen.getByText(/iniciando\.\.\./i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /iniciando\.\.\./i })).toBeDisabled();

    // Resolve a promise
    resolveAdd();

    await waitFor(() => {
      expect(screen.getByText('Já está na sua Biblioteca')).toBeInTheDocument();
    });
  });

  it('ao clicar em "Já Assisti", chama onAdd com status completed e fecha o modal', () => {
    render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
        isInLibrary={false}
      />
    );

    const jaAssistiBtn = screen.getByRole('button', { name: /Já Assisti/i });
    fireEvent.click(jaAssistiBtn);

    expect(mockOnAdd).toHaveBeenCalledWith(mockMedia, 'completed');
    expect(mockOnClose).toHaveBeenCalled();
  });

  it('deve renderizar fallback "Já está na sua Biblioteca" quando isInLibrary é true mas falta libraryItem', () => {
    render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
        isInLibrary={true}
      />
    );

    expect(screen.getByText(/Já está na sua Biblioteca/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Concluir/i })).not.toBeInTheDocument();
  });

  it('deve renderizar botões de ação (Concluir, Avaliar, Remover) quando isInLibrary é true e libraryItem é fornecido', () => {
    render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
        isInLibrary={true}
        libraryItem={mockLibraryItem}
        onRemove={mockOnRemove}
        onStatusChange={mockOnStatusChange}
        onEdit={mockOnEdit}
      />
    );

    const completeBtn = screen.getByRole('button', { name: /Concluir/i });
    const editBtn = screen.getByRole('button', { name: /Avaliar/i });
    const removeBtn = screen.getByRole('button', { name: /Remover/i });

    expect(completeBtn).toBeInTheDocument();
    expect(editBtn).toBeInTheDocument();
    expect(removeBtn).toBeInTheDocument();

    // Testa ação Concluir
    fireEvent.click(completeBtn);
    expect(mockOnStatusChange).toHaveBeenCalledWith(mockLibraryItem, 'completed');
    expect(mockOnClose).toHaveBeenCalled();
    
    // Testa ação Avaliar
    fireEvent.click(editBtn);
    expect(mockOnEdit).toHaveBeenCalledWith(mockLibraryItem);

    // Testa ação Remover
    fireEvent.click(removeBtn);
    expect(mockOnRemove).toHaveBeenCalledWith(mockLibraryItem);
  });

  it('deve renderizar logos de streaming e link do JustWatch quando watchProviders estiver disponível', () => {
    render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
      />
    );

    expect(screen.getByText(/Onde Assistir/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /via JustWatch/i })).toBeInTheDocument();

    const netflixLink = screen.getByRole('link', { name: 'Netflix' });
    const primeLink = screen.getByRole('link', { name: 'Amazon Prime Video' });

    expect(netflixLink).toBeInTheDocument();
    expect(primeLink).toBeInTheDocument();
    expect(netflixLink).toHaveAttribute('tabIndex', '0');
    expect(netflixLink).toHaveClass('tv-focus-glow');

    const netflixImg = screen.getByAltText('Netflix');
    expect(netflixImg).toHaveAttribute('src', 'https://image.tmdb.org/t/p/w185/netflix.png');
  });

  it('deve renderizar mensagem amigável quando não houver streaming disponível no Brasil', () => {
    const mediaWithoutProviders: MediaDetails = {
      ...mockMedia,
      watchProviders: {
        link: null,
        flatrate: [],
        rent: [],
        buy: [],
      },
    };

    render(
      <MediaDetailsModal
        media={mediaWithoutProviders}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
      />
    );

    expect(screen.getByText(/Não disponível em streaming no Brasil no momento/i)).toBeInTheDocument();
  });

  it('deve renderizar opção de aluguel/compra se não houver flatrate mas houver rent ou buy', () => {
    const mediaWithRent: MediaDetails = {
      ...mockMedia,
      watchProviders: {
        link: 'https://justwatch.com/movie/test',
        flatrate: [],
        rent: [
          {
            id: 2,
            name: 'Apple TV',
            logoUrl: 'https://image.tmdb.org/t/p/w185/appletv.png',
          },
        ],
        buy: [],
      },
    };

    render(
      <MediaDetailsModal
        media={mediaWithRent}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
      />
    );

    expect(screen.getByText(/Disponível para aluguel ou compra:/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Apple TV' })).toBeInTheDocument();
  });

  it('deve buscar provedores via apiFetch quando aberta a partir da busca (com watchProviders nulo)', async () => {
    const searchResultMedia: MediaDetails = {
      ...mockMedia,
      id: 95396,
      title: 'Ruptura',
      mediaType: 'tv',
      watchProviders: null, // como retornado por searchMedia
    };

    const mockDetailsWithProviders: MediaDetails = {
      ...searchResultMedia,
      watchProviders: {
        link: 'https://watch.link/ruptura',
        flatrate: [
          {
            id: 350,
            name: 'Apple TV',
            logoUrl: 'https://image.tmdb.org/t/p/w185/appletv.png',
          },
        ],
        rent: [],
        buy: [],
      },
    };

    vi.mocked(apiModule.apiFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => mockDetailsWithProviders,
    } as Response);

    render(
      <MediaDetailsModal
        media={searchResultMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
      />
    );

    expect(apiModule.apiFetch).toHaveBeenCalledWith('/tmdb/tv/95396');
    const appleTvLink = await screen.findByRole('link', { name: 'Apple TV' });
    expect(appleTvLink).toBeInTheDocument();
  });

  it('deve exibir "Começar a Assistir", "Concluir", "Avaliar" e "Remover" no mesmo lugar quando o item for plan_to_watch', () => {
    const planItem: LibraryItem = {
      ...mockLibraryItem,
      status: 'plan_to_watch',
    };

    render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
        isInLibrary={true}
        libraryItem={planItem}
        onRemove={mockOnRemove}
        onStatusChange={mockOnStatusChange}
        onEdit={mockOnEdit}
      />
    );

    const startBtn = screen.getByRole('button', { name: /Começar a Assistir/i });
    const completeBtn = screen.getByRole('button', { name: /Concluir/i });
    const editBtn = screen.getByRole('button', { name: /Avaliar/i });
    const removeBtn = screen.getByRole('button', { name: /Remover/i });

    expect(startBtn).toBeInTheDocument();
    expect(completeBtn).toBeInTheDocument();
    expect(editBtn).toBeInTheDocument();
    expect(removeBtn).toBeInTheDocument();

    // Disparar Começar a Assistir
    fireEvent.click(startBtn);
    expect(mockOnStatusChange).toHaveBeenCalledWith(planItem, 'watching');
    expect(mockOnClose).toHaveBeenCalled();
  });

  it('deve adaptar rótulos dinâmicos para Jogos ("Começar a Jogar" e "Marcar como Zerado")', () => {
    const gameItem: LibraryItem = {
      ...mockLibraryItem,
      domain: 'game',
      status: 'plan_to_watch',
    };

    render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
        isInLibrary={true}
        libraryItem={gameItem}
        onRemove={mockOnRemove}
        onStatusChange={mockOnStatusChange}
        onEdit={mockOnEdit}
      />
    );

    expect(screen.getByRole('button', { name: /Começar a Jogar/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Marcar como Zerado/i })).toBeInTheDocument();
  });

  it('deve exibir nota pessoal e resenha completa quando concluído/avaliado e ocultar botão Concluir', () => {
    const ratedItem: LibraryItem = {
      ...mockLibraryItem,
      status: 'completed',
      userRating: 3,
      notes: 'Ótimo filme de ação direta, ritmo excelente do começo ao fim.',
    };

    render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
        isInLibrary={true}
        libraryItem={ratedItem}
        onRemove={mockOnRemove}
        onStatusChange={mockOnStatusChange}
        onEdit={mockOnEdit}
      />
    );

    expect(screen.getByText('Sua Avaliação e Resenha')).toBeInTheDocument();
    expect(screen.getByText('3/5')).toBeInTheDocument();
    expect(
      screen.getByText('Ótimo filme de ação direta, ritmo excelente do começo ao fim.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Assistir Novamente/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reavaliar/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Remover/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Concluir/i })).not.toBeInTheDocument();
  });

  it('deve exibir convite clicável para adicionar opinião quando avaliado sem resenha', () => {
    const ratedNoReviewItem: LibraryItem = {
      ...mockLibraryItem,
      status: 'completed',
      userRating: 4,
      notes: null,
    };

    render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
        isInLibrary={true}
        libraryItem={ratedNoReviewItem}
        onEdit={mockOnEdit}
      />
    );

    expect(screen.getByText('4/5')).toBeInTheDocument();
    const ctaBtn = screen.getByRole('button', {
      name: /Nenhuma resenha ainda — Adicionar opinião/i,
    });
    fireEvent.click(ctaBtn);
    expect(mockOnClose).toHaveBeenCalled();
    expect(mockOnEdit).toHaveBeenCalledWith(ratedNoReviewItem);
  });

  it('deve ocultar botão "Começar a Assistir" quando status for watching', () => {
    render(
      <MediaDetailsModal
        media={mockMedia}
        isOpen={true}
        onClose={mockOnClose}
        onAdd={mockOnAdd}
        isInLibrary={true}
        libraryItem={mockLibraryItem}
        onStatusChange={mockOnStatusChange}
        onEdit={mockOnEdit}
      />
    );

    expect(screen.queryByRole('button', { name: /Começar a Assistir/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Concluir/i })).toBeInTheDocument();
  });
});

