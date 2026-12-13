import prisma from '../config/prisma.js'
import { checkCartItems, parseCartItemIds, pickCartItems } from '../utils/cartCheckout.js'

const CART_ITEM_LISTING = {
    listing: { select: { id: true, title: true, pricePerUnit: true, unit: true, images: true } }
}

/** Why this quantity of the listing can't go in the user's cart, or null when it can. */
const describeCartProblem = (listing, quantity, userId) => {
    if (!listing) return { status: 404, message: 'Listing not found' }
    if (listing.status !== 'ACTIVE') {
        return { status: 400, message: 'This listing is no longer available' }
    }
    if (listing.sellerId === userId) {
        return { status: 400, message: 'You cannot add your own listing to cart' }
    }
    if (Number(listing.quantityAvailable) < quantity) {
        return { status: 400, message: `Only ${listing.quantityAvailable} ${listing.unit} available` }
    }
    return null
}

export const getCart = async (req, res) => {
    try {
        let cart = await prisma.cart.findUnique({
            where: { userId: req.user.id },
            include: {
                items: {
                    include: {
                        listing: {
                            select: {
                                id: true,
                                title: true,
                                pricePerUnit: true,
                                quantityAvailable: true,
                                unit: true,
                                status: true,
                                images: true,
                                seller: { select: { id: true, fullName: true } }
                            }
                        }
                    }
                }
            }
        })

        if (!cart) {
            cart = { items: [], total: 0 }
        } else {
            const total = cart.items.reduce((sum, item) => {
                return sum + parseFloat(item.listing.pricePerUnit) * parseFloat(item.quantity)
            }, 0)
            cart = { ...cart, total }
        }

        return res.status(200).json({ cart })
    } catch (error) {
        console.error('Get cart error:', error)
        return res.status(500).json({ message: 'Internal server error' })
    }
}

/** POST /api/cart/items — adds to whatever is already in the cart. */
export const addToCart = async (req, res) => {
    try {
        const { listingId } = req.body
        const addedQuantity = Number(req.body.quantity)

        const [listing, cart] = await Promise.all([
            prisma.listing.findUnique({ where: { id: listingId } }),
            prisma.cart.upsert({
                where: { userId: req.user.id },
                update: {},
                create: { userId: req.user.id },
                include: { items: { where: { listingId } } }
            })
        ])

        const quantityInCart = Number(cart.items[0]?.quantity ?? 0)
        const problem = describeCartProblem(listing, quantityInCart + addedQuantity, req.user.id)
        if (problem) {
            return res.status(problem.status).json({ message: problem.message })
        }

        const cartItem = await prisma.cartItem.upsert({
            where: { cartId_listingId: { cartId: cart.id, listingId } },
            update: { quantity: { increment: addedQuantity } },
            create: { cartId: cart.id, listingId, quantity: addedQuantity },
            include: CART_ITEM_LISTING
        })

        return res.status(200).json({ message: 'Item added to cart', cartItem })
    } catch (error) {
        console.error('Add to cart error:', error)
        return res.status(500).json({ message: 'Internal server error' })
    }
}

/** PUT /api/cart/items/:listingId — replaces the quantity of an item in the cart. */
export const setCartItemQuantity = async (req, res) => {
    try {
        const { listingId } = req.params
        const quantity = Number(req.body.quantity)

        const cartItem = await prisma.cartItem.findFirst({
            where: { listingId, cart: { userId: req.user.id } },
            include: { listing: true }
        })

        if (!cartItem) {
            return res.status(404).json({ message: 'This item is not in your cart' })
        }

        const problem = describeCartProblem(cartItem.listing, quantity, req.user.id)
        if (problem) {
            return res.status(problem.status).json({ message: problem.message })
        }

        const updated = await prisma.cartItem.update({
            where: { id: cartItem.id },
            data: { quantity },
            include: CART_ITEM_LISTING
        })

        return res.status(200).json({ message: 'Quantity updated', cartItem: updated })
    } catch (error) {
        console.error('Set cart quantity error:', error)
        return res.status(500).json({ message: 'Internal server error' })
    }
}

export const removeFromCart = async (req, res) => {
    try {
        const { listingId } = req.params

        const cart = await prisma.cart.findUnique({ where: { userId: req.user.id } })

        if (!cart) {
            return res.status(404).json({ message: 'Cart not found' })
        }

        await prisma.cartItem.delete({
            where: { cartId_listingId: { cartId: cart.id, listingId } }
        })

        return res.status(200).json({ message: 'Item removed from cart' })
    } catch (error) {
        console.error('Remove from cart error:', error)
        return res.status(500).json({ message: 'Internal server error' })
    }
}

export const clearCart = async (req, res) => {
    try {
        const cart = await prisma.cart.findUnique({ where: { userId: req.user.id } })

        if (!cart) {
            return res.status(404).json({ message: 'Cart not found' })
        }

        await prisma.cartItem.deleteMany({ where: { cartId: cart.id } })

        return res.status(200).json({ message: 'Cart cleared' })
    } catch (error) {
        console.error('Clear cart error:', error)
        return res.status(500).json({ message: 'Internal server error' })
    }
}

/** GET /api/cart/validate?cartItemIds=a,b — checks those items, or the whole cart. */
export const validateCart = async (req, res) => {
    try {
        const cart = await prisma.cart.findUnique({
            where: { userId: req.user.id },
            include: {
                items: {
                    include: { listing: true }
                }
            }
        })

        if (!cart || cart.items.length === 0) {
            return res.status(400).json({ message: 'Cart is empty' })
        }

        const cartItems = pickCartItems(cart.items, parseCartItemIds(req.query.cartItemIds))
        if (!cartItems) {
            return res.status(400).json({ message: 'Some of the chosen items are no longer in your cart' })
        }

        const { issues, total } = checkCartItems(cartItems)

        return res.status(200).json({
            valid: issues.length === 0,
            issues,
            total
        })
    } catch (error) {
        console.error('Validate cart error:', error)
        return res.status(500).json({ message: 'Internal server error' })
    }
}